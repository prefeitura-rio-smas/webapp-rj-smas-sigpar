"""Testes do perfil 'area' e do ambiente de edição do banco (admin-only)."""

import pytest
from fastapi.testclient import TestClient

from app.auth import get_current_user
from app.db import connect
from app.main import app
from test_api import _seed
from test_contract_security import _as


@pytest.fixture(autouse=True)
def _limpar_override():
    yield
    app.dependency_overrides.pop(get_current_user, None)


def _criar_area(email: str = "area@local", unidade_id: int = 1) -> None:
    con = connect()
    try:
        con.execute(
            "INSERT OR REPLACE INTO usuarios (email, nome, perfil, unidade_padrao_id, ativo) "
            "VALUES (?, ?, 'area', ?, 1)",
            (email, "Área", unidade_id),
        )
        con.commit()
    finally:
        con.close()


def test_perfil_area_valido_e_tem_acesso_admin_like():
    unidade = _seed()
    _criar_area(unidade_id=unidade)
    _as("area@local")
    with TestClient(app) as client:
        r = client.get("/me")
        assert r.status_code == 200
        body = r.json()
        assert body["perfil"] == "area"
        nomes = {u["nome"] for u in body["unidades_permitidas"]}
        assert "CRAS TESTE" in nomes
        assert "NÍVEL CENTRAL" in nomes

        # contexto do NÍVEL CENTRAL:.perfil area equivale a admin
        central = client.get("/unidades/1/contexto")
        assert central.status_code == 200
        assert central.json()["pode_central"] is True


def test_area_nao_acessa_editor_do_banco():
    _seed()
    _criar_area()
    _as("area@local")
    with TestClient(app) as client:
        for path in ("/admin/db/tabelas", "/admin/db/unidades", "/admin/db/unidades/meta"):
            r = client.get(path)
            assert r.status_code == 403, path
        r = client.post("/admin/db/unidades", json={"data": {"nome": "X"}})
        assert r.status_code == 403


def test_admin_acessa_editor_e_faz_crud_de_cadastros():
    _seed()
    _as("dev@local")
    with TestClient(app) as client:
        tabelas = client.get("/admin/db/tabelas").json()
        nomes = [t["name"] for t in tabelas]
        assert "usuarios" in nomes and "unidades" in nomes
        assert "lancamentos" in nomes
        assert next(t for t in tabelas if t["name"] == "lancamentos")["kind"] == "read"

        meta = client.get("/admin/db/usuarios/meta").json()
        assert meta["pk"] == "email"
        assert any(c["name"] == "perfil" and c["writable"] for c in meta["columns"])
        assert any(c["name"] == "criado_em" and not c["writable"] for c in meta["columns"])
        assert any(o["value"] == "area" for o in meta["fk_options"]["perfil"])

        # criar usuario area via editor
        r = client.post(
            "/admin/db/usuarios",
            json={"data": {"email": "NOVA@local", "nome": "Nova Área", "perfil": "area", "ativo": 1}},
        )
        assert r.status_code == 200, r.text
        assert r.json()["row"]["email"] == "nova@local"
        assert r.json()["row"]["perfil"] == "area"

        # listar com busca
        r = client.get("/admin/db/usuarios?q=nova@local")
        assert r.status_code == 200
        assert r.json()["total"] == 1

        # editar perfil
        r = client.put(
            "/admin/db/usuarios/nova@local",
            json={"data": {"nome": "Área Editada"}},
        )
        assert r.status_code == 200
        assert r.json()["row"]["nome"] == "Área Editada"

        # perfil inválido
        r = client.post(
            "/admin/db/usuarios",
            json={"data": {"email": "invalido@local", "perfil": "superadmin"}},
        )
        assert r.status_code == 422

        # desativar (soft-delete) e reativar
        r = client.delete("/admin/db/usuarios/nova@local")
        assert r.status_code == 200
        assert r.json()["acao"] == "desativar"
        assert r.json()["row"]["ativo"] == 0
        r = client.delete("/admin/db/usuarios/nova@local")
        assert r.json()["acao"] == "reativar"
        assert r.json()["row"]["ativo"] == 1

        # tabela fora da whitelist
        assert client.get("/admin/db/sqlite_master").status_code == 404
        # tabela somente leitura rejeita escrita
        assert client.post("/admin/db/lancamentos", json={"data": {"unidade_id": 1}}).status_code == 403
        assert client.delete("/admin/db/lancamentos/1").status_code == 403

        # auditoria registrada
        con = connect()
        try:
            acoes = [r["acao"] for r in con.execute(
                "SELECT acao FROM audit_log WHERE entidade = 'db:usuarios' ORDER BY id"
            ).fetchall()]
        finally:
            con.close()
        assert "criar" in acoes and "editar" in acoes and "desativar" in acoes


def test_area_tem_permissao_de_saude_e_exclusao_como_admin(monkeypatch):
    import app.launches as launchesmod
    from test_health_mask import _payload, _seed_context

    unidade, posto, insumo = _seed_context()
    _criar_area(unidade_id=unidade)
    monkeypatch.setattr(launchesmod, "render_pdf", lambda data: b"%PDF-1.4\n%%EOF\n")

    with TestClient(app) as client:
        _as("area@local")
        r = client.post(
            "/lancamentos",
            json=_payload(unidade, posto, insumo, "2028-03-01"),
        )
        assert r.status_code == 200, r.text
        launch_id = r.json()["id"]

        con = connect()
        try:
            saude = con.execute(
                "SELECT licenca_medica FROM lancamento_postos WHERE lancamento_id = ?",
                (launch_id,),
            ).fetchone()["licenca_medica"]
        finally:
            con.close()
        assert saude == "Sim"
        assert client.get(f"/lancamentos/{launch_id}").json()["postos"][0]["licenca_medica"] == "Sim"

        r = client.delete(f"/lancamentos/{launch_id}")
        assert r.status_code == 200
        assert r.json()["ok"] is True
