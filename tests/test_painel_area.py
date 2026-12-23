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


def test_painel_area_acesso_e_resumo():
    unidade = _seed()
    _criar_area(unidade_id=unidade)
    _as("area@local")
    with TestClient(app) as client:
        r = client.get("/painel/area", params={"mes": "2099-01"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["mes"] == "2099-01-01"
        assert "totais" in body
        assert body["totais"]["unidades"] >= 2
        nomes = [u["unidade"]["nome"] for u in body["unidades"]]
        assert "CRAS TESTE" in nomes
        # sem lancamentos no mes -> pendente
        cras = next(u for u in body["unidades"] if u["unidade"]["nome"] == "CRAS TESTE")
        assert cras["status"] == "pendente"
        assert cras["lancamento"] is None


def test_painel_area_negado_para_user():
    _seed()
    _as("user@local")
    with TestClient(app) as client:
        r = client.get("/painel/area", params={"mes": "2099-01"})
        assert r.status_code == 403
