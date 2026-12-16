# Runbook — SIGPAR

> Estado atual: F-D5/F-D2/F-D7 em produção (`v0.2.1`); F-D6 com assinaturas pendentes.

## URLs

| Ambiente | Frontend | API |
|---|---|---|
| Produção | https://sigpar.web.app | https://sigpar.152.53.195.232.nip.io |
| Staging | https://sigpar-staging.web.app | https://sigpar-staging.152.53.195.232.nip.io |

## Serviços atuais (VPS)

```bash
systemctl status sigpar-api
journalctl -u sigpar-api -f
curl -s https://sigpar.152.53.195.232.nip.io/health
docker logs --tail 50 caddy-edge
```

- API prod: `127.0.0.1:3103`, `sigpar-api` (usuário `sigpar-prod`, release `/opt/sigpar/prod/current`).
- API staging: `127.0.0.1:3105`, `sigpar-api-staging` (release `/opt/sigpar-staging/current`).
- DB prod: `/var/lib/sigpar/prod/sigpar.sqlite`; staging: `/var/lib/sigpar/staging/staging.sqlite`.
- Caddy: ver `docs/operacao.md`.
- Backup: `/usr/local/bin/sigpar-backup` via `sigpar-backup.timer` (03:15 America/Sao_Paulo) + Sheet (`licenca_medica=Restrito`).

## Monitoração

- Uptime externo: `.github/workflows/uptime.yml` (15 min) abre/comenta/fecha a
  issue `[monitoracao] SIGPAR indisponivel`.
- Local: `sigpar-healthcheck.timer` (15 min) valida `/health` local e a idade do
  último backup (`backup_runs`, limite 26h); ver `docs/monitoracao.md`.
- Comandos rápidos:

```bash
curl -fsS https://sigpar.152.53.195.232.nip.io/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://sigpar.web.app
systemctl list-timers 'sigpar-*' --no-pager
sudo journalctl -u sigpar-api -n 80 --no-pager
```

## Checklist pós-deploy

- [ ] `curl /health` com `ok=true` e `db=ok`.
- [ ] `https://sigpar.web.app` HTTP 200 e versão do `app.js` nova.
- [ ] `licenca_medica` mascarado para não-admin; PDF/teste com admin.
- [ ] `sigpar-backup.service` roda e Sheet atualiza (`Restrito`).
- [ ] `sigpar-healthcheck.service` passa (API + backup < 26h).
- [ ] Run `Deploy production`/`Deploy staging` verde; rollback anotado.

## Deploy normal (automático)

1. PR para `main`; CI verde; aprovação; merge.
2. CI da `main` verde dispara `Deploy production` (`workflow_run`), que cria a release `prod-<sha12>`.
3. O environment `production` pede aprovação (revisores; self-review bloqueado; admin bypass).
4. `frontend` e `api` deployam; `smoke` valida `/health` e `sigpar.web.app`.
5. Hotfix: tag `v*` manual cai no mesmo workflow/environment.
6. Staging: push em `staging` dispara `Deploy staging` (release `staging-<sha>`).

Se o CI falhar, o deploy de produção não roda.

### Fila de deploy de produção

- Um run em `waiting` (aguardando aprovação do environment `production`) ocupa o grupo de concorrência `deploy-production` e bloqueia runs novos.
- O workflow `Supersede production deploys` roda a cada CI verde na `main` (e em tag `v*` / dispatch manual) e cancela runs antigos de `Deploy production` em `waiting`/`pending` cujo `head_sha` não é o SHA alvo. Runs `in_progress` não são interrompidos.
- Diagnóstico manual:
  ```bash
  gh run list --workflow deploy-production.yml --limit 10
  gh run cancel <run-id>          # destrava a fila (run antigo)
  gh workflow run deploy-production-supersede.yml -f dry_run=true  # simular limpeza
  ```
- Aprovação do deploy (environment `production`): revisores `leonebar`, `meirelesleonardo` e `dantasfvitor`; self-review bloqueado; bypass de admin habilitado (`dantasfvitor` é `write`, sem bypass).

## Rollback do cutover F-D4

```bash
# unit antiga (root, /root/sigpar) — backup criado no cutover
ls /etc/systemd/system/sigpar-api.service.bak-*
systemctl stop sigpar-api
cp /etc/systemd/system/sigpar-api.service.bak-<timestamp> /etc/systemd/system/sigpar-api.service
systemctl daemon-reload && systemctl start sigpar-api
# DB antigo continua em /root/sigpar/db/sigpar.sqlite
```

## Deploy de frontend (manual)

No fluxo normal o frontend deploya junto no `Deploy production`/`Deploy staging`
(WIF + `firebase deploy --only hosting:<target>`). Para publicar manualmente:

```bash
cd /root/sigpar
python3 deploy/deploy_hosting.py "mensagem"
```

## Migrações

```bash
# sempre com backup prévio em produção
PYTHONPATH=api python3 -m app.migrate --db /var/lib/sigpar/prod/sigpar.sqlite
```

## Backup

```bash
sudo systemctl start sigpar-backup.service
sudo journalctl -u sigpar-backup.service -n 30 --no-pager
```

Binário criptografado/offsite: entra na F-D5 (`age` + Drive). O backup binário é
a recuperação primária; o Sheet é snapshot legível com dados sensíveis mascarados.

## Restore (binário — backlog F-D5)

O offsite criptografado (`age`) ainda está no backlog; hoje há o backup
pré-deploy local em `/opt/sigpar/prod/backups/` (sem criptografia/offsite).

1. Baixar o `.sqlite.gz` mais recente (quando o offsite existir, o `.age`).
2. Descriptografar com a chave do cofre, se aplicável.
3. Restaurar em banco novo; validar contagens/integridade.
4. Parar API, trocar arquivo, subir, `/health` e smoke.

## Restore (Sheet — fallback)

```bash
set -a; . /etc/sigpar/sigpar-prod.env; set +a
/opt/sigpar/prod/current/.venv/bin/python /opt/sigpar/prod/current/etl/restore_from_sheet.py /tmp/sigpar-restored.sqlite
```

Atenção: desde a F-D5 o snapshot do Sheet grava `licenca_medica` como `Restrito`;
o restore do Sheet não recupera o valor real. A cópia full/criptografada está no
backlog do F-D5.

## Rollback de deploy

- Release automática `prod-<sha12>`/hotfix `v*`: o wrapper já faz health e, se falhar,
  volta o symlink. Manual:
  ```bash
  ls /opt/sigpar/prod/releases
  sudo -u sigpar-prod /usr/local/bin/sigpar-deploy-inner rollback production /opt/sigpar/prod/releases/<anterior>
  sudo systemctl restart sigpar-api
  curl -fsS https://sigpar.152.53.195.232.nip.io/health
  ```
- Backup pré-deploy: `/opt/sigpar/prod/backups/pre-<tag>-*.sqlite.gz` (restaurar
  só se houver migração incompatível).
- Frontend: `firebase hosting:rollback` (release anterior) ou redeploy do commit anterior.
- Hotfix: criar tag `v*` a partir do commit anterior; o workflow pede o environment.

## Treinamento

Roteiro, público e checklist em `docs/treinamento.md`.

## Incidentes

Ver `docs/incidentes.md`, `docs/governanca-dados.md` §9 e `SECURITY.md`.
