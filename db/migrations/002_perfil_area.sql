PRAGMA foreign_keys = OFF;

DROP VIEW IF EXISTS vw_unidades_permitidas;

CREATE TABLE usuarios_new (
  email             TEXT COLLATE NOCASE PRIMARY KEY,
  nome              TEXT,
  perfil            TEXT NOT NULL CHECK (perfil IN ('admin', 'cord', 'user', 'area')),
  unidade_padrao_id INTEGER REFERENCES unidades(id),
  territorio        TEXT,
  meta              REAL NOT NULL DEFAULT 0,
  ativo             INTEGER NOT NULL DEFAULT 1,
  criado_em         TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  atualizado_em     TEXT
);

INSERT INTO usuarios_new (
  email, nome, perfil, unidade_padrao_id, territorio, meta, ativo, criado_em, atualizado_em
)
SELECT
  email, nome, perfil, unidade_padrao_id, territorio, meta, ativo, criado_em, atualizado_em
FROM usuarios;

DROP TABLE usuarios;
ALTER TABLE usuarios_new RENAME TO usuarios;

CREATE VIEW vw_unidades_permitidas AS
SELECT
  u.email,
  un.id       AS unidade_id,
  un.nome,
  un.tipo,
  un.territorio
FROM usuarios u
JOIN unidades un
  ON un.ativo = 1
 AND (
      u.perfil IN ('admin', 'area')
   OR (u.perfil = 'cord' AND (
         un.id = u.unidade_padrao_id
      OR (un.territorio IS NOT NULL
          AND un.territorio = (SELECT u2.territorio FROM unidades u2 WHERE u2.id = u.unidade_padrao_id))
      ))
   OR (u.perfil = 'user' AND un.id = u.unidade_padrao_id)
 )
WHERE u.ativo = 1;

PRAGMA foreign_keys = ON;
