# Plano de deploy — rede local do escritório

Plano para pôr o Ledger HQ a correr numa máquina do escritório, acessível
**apenas a partir da rede local** (sem receber ligações de fora). Substitui o
acesso via Tailscale previsto na
[especificação](superpowers/specs/2026-09-04-ledger-hq-design.md) (§11) por
HTTPS servido directamente na LAN.

## 1. Escolha do equipamento

| Equipamento | Usar? | Papel |
|---|---|---|
| Portátil Asus X552LDV (8 GB RAM, SSD 256 GB) | **Sim** | Servidor único: Postgres, API e Caddy em Docker. x86_64, RAM suficiente para compilar as imagens, e a bateria funciona como UPS. |
| Raspberry Pi 3B | Não | Sem disco USB não serve de destino de backup, e 1 GB de RAM com Postgres em cartão SD não aguenta a stack. Sem papel útil. |
| Raspberry Pi 1B+ | Não | ARMv6 com 512 MB; não existe imagem `node:24-alpine` para ARMv6. |
| Supabase | **Só backup offsite** | Destino S3 (Supabase Storage) para os dumps já cifrados com `age`. **Não** como base de dados: os dados de clientes sairiam do escritório e a app deixaria de funcionar sem internet. |

## 2. Antes de começar

1. **A aplicação é de utilizador único.** Existe exactamente uma conta
   (spec §2, ADR 0002). Se várias pessoas a usarem, partilham o mesmo login e
   a mesma master password do vault.
2. **HTTPS é obrigatório.** Sem contexto seguro não há WebCrypto (vault) nem
   service worker (PWA). Sem Tailscale, o HTTPS passa a vir da CA interna do
   Caddy (`tls internal`), cuja raiz tem de ser instalada em cada
   dispositivo. A API não precisa de alterações: não depende de `trust proxy`
   nem de verificação de origem, e o cookie `Secure` funciona atrás de HTTPS.
   Mudam apenas o Caddy e o Compose.
3. **O Docker contorna o `ufw`** nas portas que publica. O isolamento face ao
   exterior vem de publicar as portas só no IP da LAN e de o router não ter
   port-forwarding.
4. **Sem segunda máquina, os backups ficam em dois sítios:** o SSD do próprio
   portátil (mesmo disco que a base de dados) e a Supabase. Se o SSD falhar,
   a recuperação depende inteiramente da cópia na Supabase e da chave privada
   `age` em papel.

## 3. Fase 0 — Alterações no repositório

**Feito** (ramo `feat/lan-deployment`), excepto a tag, que só se cria depois
do merge em `master`.

1. `docker/app.caddy`: snippet com `encode gzip`, os blocos `handle` e os
   cabeçalhos CSP. É importado pelo `docker/Caddyfile` (loopback, `:8080`) e
   pelo `docker/Caddyfile.lan`, para a CSP não divergir entre os dois.
   Copiado para a imagem pelo `docker/Dockerfile.web`. A config JSON gerada
   pelo `docker/Caddyfile` é idêntica à anterior.
2. `docker/Caddyfile.lan`: site `{$LAN_HOSTNAME:ledger.internal}, {$LAN_IP}`
   com `tls internal`. Em relação ao esboço inicial:
   - O IP e o hostname vêm do `.env` (via `environment` do serviço `web`),
     não estão escritos no ficheiro.
   - `default_sni {$LAN_IP}`: sem isto, `https://<LAN_IP>` falha o
     handshake. Um browser não envia SNI para um IP, e o Caddy escolhe então
     o certificado pelo endereço local da ligação — que, atrás do port
     publishing do Docker, é o IP do contentor e não o da LAN.
3. `docker-compose.lan.yml`: publica `${LAN_IP}:80` e `${LAN_IP}:443`
   (`ports: !override`), monta o `Caddyfile.lan` e o volume `caddy-data` em
   `/data`. `LAN_IP` é obrigatório (`${LAN_IP:?...}`): vazio, o Compose
   recusa arrancar em vez de publicar em todas as interfaces.
4. `.env.example`: `LAN_IP`, `LAN_HOSTNAME` e `COMPOSE_FILE` foram
   acrescentados **comentados**. O setup de desenvolvimento faz
   `cp .env.example .env && docker compose up -d postgres`; com
   `COMPOSE_FILE` activo e `LAN_IP` vazio, esse comando passaria a falhar.
   No servidor, descomentam-se na Fase 3.
5. `docs/operations.md`, `docs/security-model.md` e `README.md` descrevem o
   acesso só pela LAN. O Tailscale fica documentado como alternativa (o
   `docker-compose.yml` sozinho continua a publicar só em
   `127.0.0.1:8080`). O `security-model.md` acrescenta dois riscos novos:
   qualquer dispositivo na LAN chega ao servidor, e a chave da CA interna
   (no volume `caddy-data`, sem name constraints) permite fazer-se passar por
   qualquer site perante os dispositivos que confiam na raiz.
6. **Por fazer:** depois do merge em `master` com CI verde,
   `git tag v1.0.0 && git push --tags`. O deploy faz-se sempre a partir de
   tags.

Verificado localmente: `caddy validate` nos dois Caddyfiles; `docker compose
config` com e sem override; stack completa com `LAN_IP=127.0.0.1` —
`/api/v1/health` devolve `{"status":"ok"}` por hostname e por IP com a raiz
exportada, a SPA é servida com a CSP, HTTP redirecciona para HTTPS (308), e a
CA mantém-se ao recriar o contentor com o mesmo volume.

## 4. Fase 1 — Rede (router)

1. Ligar o portátil **por cabo** e desligar o Wi-Fi dele.
2. Criar uma **reserva DHCP** para o MAC do portátil (ex.: `192.168.1.50`).
3. Se o router permitir entradas de DNS local: `ledger.internal` →
   `192.168.1.50`. Caso contrário, usar `https://192.168.1.50` — o
   certificado cobre ambos.
4. Confirmar que **não existe port-forwarding** para o portátil e
   **desligar o UPnP**.

## 5. Fase 2 — Preparar o portátil

1. Verificar o hardware:
   - Bateria: comparar `energy_full` com `energy_full_design` em
     `/sys/class/power_supply/BAT0/`. Bateria inchada → retirar.
   - SSD: `sudo smartctl -a /dev/sda`.
2. Instalar **Ubuntu Server 24.04 LTS** com a opção **"encrypt LVM"
   (LUKS)**. O registo de clientes (NIF, NISS, datas de nascimento) e os
   anexos estão em claro no disco — só o vault é cifrado — e o LUKS
   protege-os em caso de roubo. O custo é baixo: depois de um corte de
   energia longo alguém tem de ligar o portátil de qualquer forma, e
   introduz a passphrase nesse momento.
3. Sistema base:

   ```bash
   sudo timedatectl set-timezone Europe/Lisbon

   # /etc/systemd/logind.conf
   #   HandleLidSwitch=ignore
   #   HandleLidSwitchExternalPower=ignore
   sudo systemctl restart systemd-logind

   sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
   ```

4. SSH apenas com chave (`PasswordAuthentication no` em
   `/etc/ssh/sshd_config`).
5. Firewall:

   ```bash
   sudo ufw default deny incoming
   sudo ufw allow from 192.168.1.0/24 to any port 22
   sudo ufw enable
   ```

6. Manter activo o `unattended-upgrades` (vem ligado por omissão).
7. Bateria:
   - Se existir `/sys/class/power_supply/BAT0/charge_control_end_threshold`,
     escrever `80` para prolongar a vida da bateria.
   - Script em cron a cada minuto que desliga a stack e a máquina de forma
     limpa quando a bateria está a descarregar e abaixo de 20%:

     ```bash
     #!/usr/bin/env bash
     BAT=/sys/class/power_supply/BAT0
     if [ "$(cat $BAT/status)" = "Discharging" ] && [ "$(cat $BAT/capacity)" -lt 20 ]; then
       cd /home/<utilizador>/ledger-hq && docker compose stop
       shutdown -h now
     fi
     ```

8. Instalar Docker Engine e o plugin Compose a partir do repositório oficial
   da Docker.

## 6. Fase 3 — Deploy da stack

1. No portátil, `ssh-keygen` e adicionar a chave pública como **deploy key
   só de leitura** no GitHub.
2. Clonar e fixar a versão:

   ```bash
   git clone git@github.com:<repo>.git ledger-hq
   cd ledger-hq
   git checkout v1.0.0
   ```

3. Configurar o ambiente:

   ```bash
   cp .env.example .env
   # POSTGRES_PASSWORD:  openssl rand -base64 24
   # AUTH_SALT_SECRET:   openssl rand -base64 32
   # Descomentar e preencher:
   # LAN_IP=192.168.1.50
   # COMPOSE_FILE=docker-compose.yml:docker-compose.lan.yml
   chmod 600 .env
   ```

4. Arrancar (as migrações correm automaticamente no arranque da API):

   ```bash
   docker compose up -d --build
   ```

5. Exportar a raiz da CA e verificar:

   ```bash
   docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./ledger-ca.crt
   curl --cacert ledger-ca.crt https://ledger.internal/api/v1/health   # {"status":"ok"}
   ```

6. Corrigir as permissões da pasta de anexos (ver `docs/operations.md`):

   ```bash
   docker compose exec -T api sh -c 'stat -c "%a %U" /var/lib/ledger-hq/attachments'
   docker compose exec -T api chmod 700 /var/lib/ledger-hq/attachments
   ```

## 7. Fase 4 — Confiar na CA em cada dispositivo

Instalar `ledger-ca.crt` como autoridade de certificação de raiz:

- **Windows:** "Autoridades de Certificação de Raiz Fidedigna".
- **macOS:** Keychain → Sistema → "Confiar sempre".
- **Android:** Definições → Segurança → Encriptação e credenciais → Instalar
  certificado → Certificado CA. O Chrome aceita CAs instaladas pelo
  utilizador.
- **iOS:** instalar o perfil e activar em Definições → Geral → Informações →
  Definições de confiança de certificados.
- **Firefox:** importar também no próprio browser, ou activar
  `security.enterprise_roots.enabled`.

A raiz é válida 10 anos; os certificados intermédios e finais são renovados
automaticamente pelo Caddy. Se o volume `caddy-data` se perder, gera-se uma
CA nova e é preciso repetir esta fase em todos os dispositivos.

## 8. Fase 5 — Conta e backups

1. Abrir `https://ledger.internal` e criar a conta. **Escrever o recovery
   code em papel** e guardá-lo fora do escritório.
2. `age-keygen`: a chave pública vai para `BACKUP_AGE_RECIPIENT` no `.env`;
   a chave privada fica **apenas em papel**, fora do escritório e separada
   do recovery code.
3. Supabase:
   - Criar um projecto e um bucket **privado** (ex.: `ledger-hq`).
   - Em Storage → S3 Connection, gerar access key e secret.
   - No portátil, `rclone config` com um remote `supa`: tipo `s3`, provider
     `Other`, endpoint `https://<ref>.supabase.co/storage/v1/s3` e a região
     indicada na mesma página.
   - No `.env`: `BACKUP_LOCAL_DIR=/var/backups/ledger-hq` e
     `BACKUP_REMOTE=supa:ledger-hq`.
   - Testar: `rclone lsd supa:`.
4. Agendar o backup às 03:30 — os crons de faturação e obrigações da API
   correm às 03:00:

   ```bash
   chmod +x docker/backup.sh
   crontab -e
   # 30 3 * * * /home/<utilizador>/ledger-hq/docker/backup.sh >> /var/log/ledger-hq-backup.log 2>&1
   ```

5. Retenção remota: o `backup.sh` só limpa a cópia local (30 dias). Na
   Supabase os ficheiros acumulam e o plano gratuito tem 1 GB. Acrescentar
   uma limpeza mensal:

   ```bash
   # 0 4 1 * * rclone delete --min-age 90d supa:ledger-hq
   ```

6. **A verificar:** projectos do plano gratuito da Supabase são pausados ao
   fim de 7 dias de inactividade. Não está confirmado que os uploads S3
   diários contem como actividade. Confirmar ao fim de duas semanas; se o
   projecto for pausado, passar para um plano pago ou usar outro destino S3
   (ex.: Backblaze B2).

## 9. Fase 6 — Verificação antes de entrar em produção

1. Correr `./docker/backup.sh` manualmente e fazer o **restore drill**
   completo descrito em `docs/operations.md`, a partir do ficheiro
   descarregado da Supabase (não só da cópia local).
2. Confirmar que `GET /api/v1/system/health-report` mostra o último backup
   como `OK`.
3. `sudo reboot` → desbloquear o LUKS → confirmar que a stack volta sozinha
   (`restart: unless-stopped`).
4. Desligar o carregador: a app continua a funcionar, e o script de bateria
   desliga a máquina de forma limpa abaixo de 20%.
5. Em cada dispositivo: login, abrir o vault, instalar a PWA, testar modo
   offline.
6. A partir de fora da rede (ex.: telemóvel em dados móveis), confirmar que
   a app **não** está acessível.

## 10. Processo de actualização

```bash
# No Mac: merge em master com CI verde
git tag v1.x.y && git push --tags

# No servidor
cd ~/ledger-hq
./docker/backup.sh                         # backup antes de qualquer alteração
git fetch --tags && git checkout v1.x.y
docker compose up -d --build
curl --cacert ledger-ca.crt https://ledger.internal/api/v1/health
```

Rollback: secção "Rollback" de `docs/operations.md`, voltando à tag anterior.
Actualizações com migrações pesadas fazem-se fora do horário de trabalho.
