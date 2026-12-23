from __future__ import annotations

import json
import math
import sqlite3
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .auth import get_current_user
from .db import connect
from .launches import now_brt
from .permissions import get_usuario_ativo, is_db_admin

router = APIRouter(prefix="/admin/db", tags=["admin-db"])


def db_admin(user: dict = Depends(get_current_user)) -> dict:
    usuario = get_usuario_ativo(user["email"])
    if not is_db_admin(usuario):
        raise HTTPException(status_code=403, detail="apenas admin pode acessar o editor de banco")
    return usuario


class RowIn(BaseModel):
    data: dict[str, Any] = Field(default_factory=dict)


def _table_info(con: sqlite3.Connection, table: str) -> list[dict]:
    rows = con.execute(f"PRAGMA table_info('{table}')").fetchall()
    return [dict(r) for r in rows]


def _fk_info(con: sqlite3.Connection, table: str) -> list[dict]:
    return [dict(r) for r in con.execute(f"PRAGMA foreign_key_list('{table}')").fetchall()]


# Whitelist of tables exposed in the editor.
# kind: 'edit' (CRUD) or 'read' (list/view only)
TABLES: dict[str, dict[str, Any]] = {
    "usuarios": {
        "kind": "edit",
        "label": "Usuários",
        "pk": "email",
        "pk_type": "str",
        "default_order": "perfil, email",
        "search": ["email", "nome", "perfil", "territorio"],
    },
    "unidades": {
        "kind": "edit",
        "label": "Unidades",
        "pk": "id",
        "pk_type": "int",
        "default_order": "nome",
        "search": ["nome", "tipo", "territorio", "legacy_id"],
    },
    "itens_contrato": {
        "kind": "edit",
        "label": "Itens de contrato",
        "pk": "id",
        "pk_type": "int",
        "default_order": "id",
        "search": ["codigo", "instituicao", "cnpj", "instrumento", "processo_instrutivo"],
    },
    "postos": {
        "kind": "edit",
        "label": "Postos",
        "pk": "id",
        "pk_type": "int",
        "default_order": "unidade_id, ordem, id",
        "search": ["nome", "legacy_id"],
    },
    "insumos": {
        "kind": "edit",
        "label": "Insumos",
        "pk": "id",
        "pk_type": "int",
        "default_order": "tipo_unidade, ordem, id",
        "search": ["tipo_unidade", "subitem", "descricao", "legacy_id"],
    },
    "kit_operacional": {
        "kind": "edit",
        "label": "Kit operacional",
        "pk": "id",
        "pk_type": "int",
        "default_order": "tipo_unidade, ordem, id",
        "search": ["tipo_unidade", "subitem", "descricao", "legacy_id"],
    },
    "veiculos": {
        "kind": "edit",
        "label": "Veículos",
        "pk": "id",
        "pk_type": "int",
        "default_order": "unidade_id, nome, id",
        "search": ["nome"],
    },
    "avaliacoes_servico": {
        "kind": "edit",
        "label": "Avaliações de serviço",
        "pk": "id",
        "pk_type": "int",
        "default_order": "unidade_id, referencia_mes DESC, id DESC",
        "search": ["criterio", "referencia_mes"],
    },
    "lancamentos": {
        "kind": "read",
        "label": "Lançamentos (leitura)",
        "pk": "id",
        "pk_type": "int",
        "default_order": "id DESC",
        "search": ["legacy_id", "unidade_nome", "referencia_mes", "autor_email", "status"],
    },
    "audit_log": {
        "kind": "read",
        "label": "Audit log (leitura)",
        "pk": "id",
        "pk_type": "int",
        "default_order": "id DESC",
        "search": ["ator_email", "acao", "entidade", "entidade_id"],
    },
    "backup_runs": {
        "kind": "read",
        "label": "Backups (leitura)",
        "pk": "id",
        "pk_type": "int",
        "default_order": "id DESC",
        "search": ["status", "sheet_id", "detalhe", "erro"],
    },
    "schema_meta": {
        "kind": "read",
        "label": "Schema meta (leitura)",
        "pk": "key",
        "pk_type": "str",
        "default_order": "key",
        "search": ["key", "value"],
    },
}

READ_ONLY_COLS = {"id", "criado_em", "created_at"}
USUARIO_ALLOWED = {
    "email", "nome", "perfil", "unidade_padrao_id", "territorio", "meta", "ativo", "atualizado_em"
}
PERFIS = {"admin", "cord", "user", "area"}


def _spec(table: str) -> dict[str, Any]:
    spec = TABLES.get(table)
    if not spec:
        raise HTTPException(status_code=404, detail="tabela nao permitida")
    return spec


def _coerce_pk(spec: dict[str, Any], raw: str) -> Any:
    if spec["pk_type"] == "int":
        try:
            return int(raw)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="id invalido") from exc
    value = str(raw).strip()
    if not value:
        raise HTTPException(status_code=400, detail="id invalido")
    if spec["pk"] == "email":
        value = value.lower()
    return value


def _columns(con: sqlite3.Connection, table: str) -> list[dict]:
    info = _table_info(con, table)
    cols = []
    for c in info:
        cols.append(
            {
                "name": c["name"],
                "type": c["type"],
                "notnull": bool(c["notnull"]),
                "pk": bool(c["pk"]),
                "default": c["dflt_value"],
            }
        )
    return cols


def _writable_columns(con: sqlite3.Connection, table: str, spec: dict[str, Any]) -> list[str]:
    cols = [c["name"] for c in _columns(con, table)]
    if table == "usuarios":
        return [c for c in cols if c in USUARIO_ALLOWED]
    pk = spec["pk"]
    # allow pk on insert for non-autoincrement natural keys? only email for usuarios handled above
    return [c for c in cols if c not in READ_ONLY_COLS and c != pk]


def _normalize_value(table: str, col: str, value: Any) -> Any:
    if value == "":
        # empty string: keep for text fields? better treat as None for nullable numeric/id fields
        pass
    if col == "email" and isinstance(value, str):
        return value.strip().lower()
    if table == "usuarios" and col == "perfil":
        v = str(value or "").strip().lower()
        if v not in PERFIS:
            raise HTTPException(status_code=422, detail="perfil invalido")
        return v
    if isinstance(value, str):
        v = value.strip()
        if v == "":
            return None
        # try to coerce numeric-looking fields
        if col.endswith("_id") or col in {"id", "ordem", "posto_id", "insumo_id", "veiculo_id", "unidade_padrao_id"}:
            try:
                return int(v)
            except ValueError:
                return v
        if col in {"meta", "postos_previstos", "lanches_previstos", "previsao", "quantidade", "media", "satisfacao", "nota"}:
            try:
                return float(v.replace(",", "."))
            except ValueError:
                return v
        if col in {"ativo", "aluguel", "duplicado"}:
            if v.lower() in {"1", "true", "sim", "yes"}:
                return 1
            if v.lower() in {"0", "false", "nao", "não", "no"}:
                return 0
            try:
                return int(v)
            except ValueError:
                return v
        return v
    if isinstance(value, bool):
        # sqlite uses ints in our schema
        if col in {"ativo", "aluguel", "duplicado", "ocupado"} or col.startswith("nota"):
            return 1 if value else 0
        return int(value)
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        # keep ints as ints when possible
        if col in {"ativo", "aluguel", "duplicado"} and value.is_integer():
            return int(value)
        return value
    return value


def _validate_row(table: str, data: dict[str, Any], *, partial: bool) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in data.items():
        out[k] = _normalize_value(table, k, v)

    if table == "usuarios":
        if not partial or "email" in out:
            email = str(out.get("email") or "").strip().lower()
            if not email or "@" not in email:
                raise HTTPException(status_code=422, detail="email invalido")
            out["email"] = email
        if not partial or "perfil" in out:
            perfil = str(out.get("perfil") or "").strip().lower()
            if perfil not in PERFIS:
                raise HTTPException(status_code=422, detail="perfil invalido")
            out["perfil"] = perfil
        if "ativo" in out and out["ativo"] is None:
            out["ativo"] = 1
        if "meta" in out and out["meta"] is None:
            out["meta"] = 0
    if table == "unidades":
        if not partial or "nome" in out:
            nome = str(out.get("nome") or "").strip()
            if not nome:
                raise HTTPException(status_code=422, detail="nome obrigatorio")
            out["nome"] = nome
            out["nome_norm"] = nome.lower()
        if "ativo" in out and out["ativo"] is None:
            out["ativo"] = 1
    if table in {"postos", "insumos", "kit_operacional"}:
        if not partial or "descricao" in out:
            if not str(out.get("descricao") or out.get("nome") or "").strip():
                # postos use nome; insumos/kit use descricao
                if table == "postos" and not str(out.get("nome") or "").strip():
                    raise HTTPException(status_code=422, detail="nome obrigatorio")
                if table != "postos" and not str(out.get("descricao") or "").strip():
                    raise HTTPException(status_code=422, detail="descricao obrigatoria")
        if table == "postos" and "nome" in out:
            out["nome"] = str(out.get("nome") or "").strip()
        if table != "postos" and "descricao" in out:
            out["descricao"] = str(out.get("descricao") or "").strip()
    if table == "veiculos":
        if (not partial or "nome" in out) and not str(out.get("nome") or "").strip():
            raise HTTPException(status_code=422, detail="nome obrigatorio")
        if "nome" in out:
            out["nome"] = str(out.get("nome") or "").strip()
    if table == "avaliacoes_servico":
        for col in ("criterio", "referencia_mes"):
            if (not partial or col in out) and not str(out.get(col) or "").strip():
                raise HTTPException(status_code=422, detail=f"{col} obrigatorio")
    if table == "itens_contrato":
        if (not partial or "codigo" in out) and not str(out.get("codigo") or "").strip():
            raise HTTPException(status_code=422, detail="codigo obrigatorio")
        if "codigo" in out:
            out["codigo"] = str(out.get("codigo") or "").strip()
    return out

def _row_to_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row else None


def _get_row(con: sqlite3.Connection, table: str, spec: dict[str, Any], pk: Any) -> dict | None:
    row = con.execute(
        f'SELECT * FROM "{table}" WHERE "{spec["pk"]}" = ?',
        (pk,),
    ).fetchone()
    return _row_to_dict(row)


def _audit(
    con: sqlite3.Connection,
    ator: str,
    acao: str,
    entidade: str,
    entidade_id: str,
    antes: dict | None,
    depois: dict | None,
) -> None:
    con.execute(
        "INSERT INTO audit_log (ator_email,acao,entidade,entidade_id,antes_json,depois_json) "
        "VALUES (?,?,?,?,?,?)",
        (
            ator,
            acao,
            entidade,
            entidade_id,
            json.dumps(antes, ensure_ascii=False, default=str) if antes else None,
            json.dumps(depois, ensure_ascii=False, default=str) if depois else None,
        ),
    )


def _label_for(table: str, row: dict[str, Any]) -> str:
    for key in ("nome", "codigo", "descricao", "email", "legacy_id", "key"):
        val = row.get(key)
        if val:
            return str(val)
    return str(row.get(TABLES[table]["pk"], ""))


def _options_for(con: sqlite3.Connection, table: str, limit: int = 500) -> list[dict]:
    spec = TABLES[table]
    pk = spec["pk"]
    # choose a friendly label column
    label_col = "nome"
    for cand in ("nome", "codigo", "descricao", "email", "legacy_id", "key"):
        cols = [c["name"] for c in _columns(con, table)]
        if cand in cols:
            label_col = cand
            break
    order = spec["default_order"]
    rows = con.execute(
        f'SELECT "{pk}" AS value, "{label_col}" AS label FROM "{table}" ORDER BY {order} LIMIT ?',
        (limit,),
    ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        out.append({"value": d["value"], "label": str(d["label"]) if d["label"] is not None else str(d["value"])})
    return out


def _fk_options(con: sqlite3.Connection, table: str) -> dict[str, list[dict]]:
    options: dict[str, list[dict]] = {}
    for fk in _fk_info(con, table):
        ref_table = fk["table"]
        from_col = fk["from"]
        if ref_table in TABLES:
            options[from_col] = _options_for(con, ref_table)
    # common friendly option sets
    if table == "usuarios":
        options.setdefault("perfil", [{"value": p, "label": p} for p in ["admin", "area", "cord", "user"]])
    if table in {"insumos", "kit_operacional", "unidades"}:
        rows = con.execute(
            "SELECT DISTINCT tipo FROM unidades WHERE tipo IS NOT NULL AND tipo <> '' ORDER BY tipo"
        ).fetchall()
        tipos = [{"value": r["tipo"], "label": r["tipo"]} for r in rows]
        if table == "unidades":
            options.setdefault("tipo", tipos)
        else:
            options.setdefault("tipo_unidade", tipos)
    return options


@router.get("/tabelas")
def listar_tabelas(_: dict = Depends(db_admin)) -> list[dict]:
    return [
        {"name": name, "label": spec["label"], "kind": spec["kind"], "pk": spec["pk"]}
        for name, spec in TABLES.items()
    ]


@router.get("/{table}/meta")
def meta_tabela(table: str, _: dict = Depends(db_admin)) -> dict:
    spec = _spec(table)
    con = connect()
    try:
        cols = _columns(con, table)
        writable = set(_writable_columns(con, table, spec))
        for c in cols:
            c["writable"] = c["name"] in writable and spec["kind"] == "edit"
        return {
            "name": table,
            "label": spec["label"],
            "kind": spec["kind"],
            "pk": spec["pk"],
            "columns": cols,
            "search": spec.get("search", []),
            "default_order": spec.get("default_order", spec["pk"]),
            "fk_options": _fk_options(con, table),
        }
    finally:
        con.close()


@router.get("/{table}")
def listar_registros(
    table: str,
    q: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    order_by: str | None = Query(default=None),
    order_dir: str = Query(default="asc"),
    _: dict = Depends(db_admin),
) -> dict:
    spec = _spec(table)
    con = connect()
    try:
        cols = [c["name"] for c in _columns(con, table)]
        search_cols = [c for c in spec.get("search", []) if c in cols]
        where = []
        params: list[Any] = []
        if q and search_cols:
            like = f"%{q.strip()}%"
            where.append("(" + " OR ".join([f'CAST("{c}" AS TEXT) LIKE ?' for c in search_cols]) + ")")
            params.extend([like] * len(search_cols))
        where_sql = f" WHERE {' AND '.join(where)}" if where else ""

        ob = spec.get("default_order", spec["pk"])
        direction = "DESC" if str(order_dir).lower() == "desc" else "ASC"
        if order_by and order_by in cols:
            ob = f'"{order_by}" {direction}'
        else:
            # default_order may already include direction
            ob = ob

        total = con.execute(f'SELECT COUNT(*) AS n FROM "{table}"{where_sql}', params).fetchone()["n"]
        rows = con.execute(
            f'SELECT * FROM "{table}"{where_sql} ORDER BY {ob} LIMIT ? OFFSET ?',
            [*params, limit, offset],
        ).fetchall()
        return {
            "table": table,
            "total": total,
            "limit": limit,
            "offset": offset,
            "rows": [dict(r) for r in rows],
        }
    finally:
        con.close()


@router.get("/{table}/{pk}")
def obter_registro(table: str, pk: str, _: dict = Depends(db_admin)) -> dict:
    spec = _spec(table)
    con = connect()
    try:
        row = _get_row(con, table, spec, _coerce_pk(spec, pk))
        if not row:
            raise HTTPException(status_code=404, detail="registro nao encontrado")
        return row
    finally:
        con.close()


@router.post("/{table}")
def criar_registro(table: str, payload: RowIn, usuario: dict = Depends(db_admin)) -> dict:
    spec = _spec(table)
    if spec["kind"] != "edit":
        raise HTTPException(status_code=403, detail="tabela somente leitura")
    con = connect()
    try:
        writable = _writable_columns(con, table, spec)
        data = {k: v for k, v in payload.data.items() if k in writable}
        if table == "usuarios":
            # email is PK but must be provided
            if "email" in payload.data:
                data["email"] = payload.data["email"]
        data = _validate_row(table, data, partial=False)
        if table == "usuarios":
            if "email" not in data:
                raise HTTPException(status_code=422, detail="email obrigatorio")
            data.setdefault("ativo", 1)
            data.setdefault("meta", 0)
            data.setdefault("atualizado_em", now_brt())
        if table == "unidades":
            data.setdefault("ativo", 1)
            data.setdefault("postos_previstos", 0)
            data.setdefault("lanches_previstos", 0)
            data.setdefault("aluguel", 0)
        if table in {"postos", "insumos", "kit_operacional"}:
            data.setdefault("ativo", 1)
        if not data:
            raise HTTPException(status_code=422, detail="nenhum campo valido")

        cols = list(data.keys())
        marks = ", ".join(["?"] * len(cols))
        col_sql = ", ".join([f'"{c}"' for c in cols])
        cur = con.execute(
            f'INSERT INTO "{table}" ({col_sql}) VALUES ({marks})',
            [data[c] for c in cols],
        )
        pk = spec["pk"]
        pk_value = data.get(pk) if pk in data else cur.lastrowid
        # for usuarios email is pk
        if table == "usuarios":
            pk_value = data["email"]
        row = _get_row(con, table, spec, pk_value)
        _audit(con, usuario["email"], "criar", f"db:{table}", str(pk_value), None, row)
        con.commit()
        return {"ok": True, "pk": pk_value, "row": row}
    except sqlite3.IntegrityError as exc:
        con.rollback()
        raise HTTPException(status_code=409, detail=f"violacao de integridade: {exc}") from exc
    except HTTPException:
        con.rollback()
        raise
    finally:
        con.close()

@router.put("/{table}/{pk}")
def atualizar_registro(table: str, pk: str, payload: RowIn, usuario: dict = Depends(db_admin)) -> dict:
    spec = _spec(table)
    if spec["kind"] != "edit":
        raise HTTPException(status_code=403, detail="tabela somente leitura")
    con = connect()
    try:
        pk_value = _coerce_pk(spec, pk)
        before = _get_row(con, table, spec, pk_value)
        if not before:
            raise HTTPException(status_code=404, detail="registro nao encontrado")
        writable = _writable_columns(con, table, spec)
        data = {k: v for k, v in payload.data.items() if k in writable}
        # don't allow pk change except usuarios? better disallow
        data.pop(spec["pk"], None)
        data = _validate_row(table, data, partial=True)
        if table == "usuarios":
            data["atualizado_em"] = now_brt()
        if not data:
            raise HTTPException(status_code=422, detail="nenhum campo valido")

        sets = ", ".join([f'"{c}" = ?' for c in data.keys()])
        params = [data[c] for c in data.keys()]
        params.append(pk_value)
        con.execute(
            f'UPDATE "{table}" SET {sets} WHERE "{spec["pk"]}" = ?',
            params,
        )
        after = _get_row(con, table, spec, pk_value)
        _audit(con, usuario["email"], "editar", f"db:{table}", str(pk_value), before, after)
        con.commit()
        return {"ok": True, "pk": pk_value, "row": after}
    except sqlite3.IntegrityError as exc:
        con.rollback()
        raise HTTPException(status_code=409, detail=f"violacao de integridade: {exc}") from exc
    except HTTPException:
        con.rollback()
        raise
    finally:
        con.close()


@router.delete("/{table}/{pk}")
def excluir_registro(table: str, pk: str, usuario: dict = Depends(db_admin)) -> dict:
    spec = _spec(table)
    if spec["kind"] != "edit":
        raise HTTPException(status_code=403, detail="tabela somente leitura")
    con = connect()
    try:
        pk_value = _coerce_pk(spec, pk)
        before = _get_row(con, table, spec, pk_value)
        if not before:
            raise HTTPException(status_code=404, detail="registro nao encontrado")

        # Prefer soft-delete when table has `ativo`
        if "ativo" in before:
            new_ativo = 0 if int(before.get("ativo") or 0) == 1 else 1
            sets = '"ativo" = ?'
            params: list[Any] = [new_ativo]
            if table == "usuarios":
                sets += ', "atualizado_em" = ?'
                params.append(now_brt())
            params.append(pk_value)
            con.execute(
                f'UPDATE "{table}" SET {sets} WHERE "{spec["pk"]}" = ?',
                params,
            )
            after = _get_row(con, table, spec, pk_value)
            acao = "desativar" if new_ativo == 0 else "reativar"
            _audit(con, usuario["email"], acao, f"db:{table}", str(pk_value), before, after)
            con.commit()
            return {"ok": True, "acao": acao, "pk": pk_value, "row": after}

        # Hard delete only for safe tables (no dependents expected or FK will protect)
        con.execute(f'DELETE FROM "{table}" WHERE "{spec["pk"]}" = ?', (pk_value,))
        _audit(con, usuario["email"], "excluir", f"db:{table}", str(pk_value), before, None)
        con.commit()
        return {"ok": True, "acao": "excluir", "pk": pk_value}
    except sqlite3.IntegrityError as exc:
        con.rollback()
        raise HTTPException(status_code=409, detail=f"violacao de integridade: {exc}") from exc
    except HTTPException:
        con.rollback()
        raise
    finally:
        con.close()
