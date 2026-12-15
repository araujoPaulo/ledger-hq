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
| Disco de 1 TB, montado em `/srv/dados` | **Sim** | Destino dos backups locais (`/srv/dados/ledger-backups`): um disco diferente do da base de dados. A base de dados e os anexos ficam no SSD interno — um disco externo é mais lento, e uma ligação USB que caia corrompe o Postgres. |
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
4. **Sem segunda máquina, os backups ficam em dois sítios:** o disco de 1 TB
   anexado ao portátil (`/srv/dados`, diferente do SSD da base de dados) e a
   Supabase. Uma falha do SSD recupera-se a partir da cópia local; perder o
   portátil inteiro (roubo, incêndio) deixa só a cópia na Supabase. Em
   qualquer dos casos é precisa a chave privada `age` em papel.
5. **Acesso por mDNS.** O router não permite entradas de DNS local, por isso
   o nome da app é o hostname do portátil anunciado por mDNS:
   `https://paulo-server.local`. O IP continua a funcionar como alternativa
   (`https://<LAN_IP>`); o certificado cobre os dois.

## 3. Fase 0 — Alterações no repositório

**Feito.** PR #10 (`feat/lan-deployment`) em `master`, tag `v1.0.0` sobre
esse merge.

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
6. Tag `v1.0.0` criada depois do merge em `master`. O deploy faz-se sempre
   a partir de tags.

Verificado localmente: `caddy validate` nos dois Caddyfiles; `docker compose
config` com e sem override; stack completa com `LAN_IP=127.0.0.1` —
`/api/v1/health` devolve `{"status":"ok"}` por hostname e por IP com a raiz
exportada, a SPA é servida com a CSP, HTTP redirecciona para HTTPS (308), e a
CA mantém-se ao recriar o contentor com o mesmo volume.

## 4. Fase 1 — Rede (router)

**Feito.**

1. Ligar o portátil **por cabo** e desligar o Wi-Fi dele.
2. Criar uma **reserva DHCP** para o MAC do portátil (ex.: `192.168.1.50`).
3. DNS local: o router **não** permite entradas locais. O nome passa a vir
   de mDNS (`paulo-server.local`, Fase 2, ponto 9).
4. Confirmar que **não existe port-forwarding** para o portátil e
   **desligar o UPnP**.

## 5. Fase 2 — Preparar o portátil

**Feito.**

1. Verificar o hardware:
   - Bateria: comparar `energy_full` com `energy_full_design` em
     `/sys/class/power_supply/BAT0/`. Bateria inchada → retirar.
   - SSD: `sudo smartctl -a /dev/sda`.
2. Instalar **Ubuntu Server 24.04 LTS**. O plano recomendava a opção
   **"encrypt LVM" (LUKS)**: o registo de clientes (NIF, NISS, datas de
   nascimento) e os anexos estão em claro no disco — só o vault é cifrado —
   e o LUKS protege-os em caso de roubo.

   **Decisão (2026-12-15): o servidor foi instalado sem LUKS, e o risco foi
   aceite.** Quem levar o portátil (ou o SSD) leva a base de dados, os
   anexos e a chave da CA interna (volume `caddy-data`), com a qual pode
   fazer-se passar por qualquer site perante os dispositivos que confiam na
   raiz. A segurança física da máquina é o único controlo. Os backups não
   são afectados: estão cifrados com `age`. Em contrapartida, um reboot não
   precisa de ninguém ao teclado. Se o servidor for reinstalado, reavaliar
   — a reinstalação com restore é ela própria um restore drill real.
3. Sistema base:

   ```bash
   sudo timedatectl set-timezone Europe/Lisbon

   # /etc/systemd/logind.conf
   #   HandleLidSwitch=ignore
   #   HandleLidSwitchExternalPower=ignore
   sudo systemctl restart systemd-logind

   sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
   ```

4. SSH apenas com chave. Primeiro `ssh-copy-id` a partir do Mac e confirmar
   que entra sem password; só depois desligar as passwords. A configuração
   vai num drop-in com prefixo `00-`, porque no sshd ganha o primeiro valor
   lido e o Ubuntu 24.04 pode trazer um `50-cloud-init.conf` com
   `PasswordAuthentication yes`:

   ```bash
   echo -e "PasswordAuthentication no\nKbdInteractiveAuthentication no" \
     | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf
   sudo sshd -t && sudo systemctl restart ssh
   # noutro terminal: ssh -o PubkeyAuthentication=no ... → Permission denied
   ```

   **Chave de recuperação:** uma segunda chave ed25519, com passphrase,
   autorizada no servidor e guardada em pen (duas cópias). A passphrase fica
   num gestor de passwords ou em papel, nunca na pen. Serve para entrar a
   partir de outro PC na LAN se o Mac faltar. Perdida a pen, apaga-se a
   linha correspondente em `~/.ssh/authorized_keys`. O último recurso é
   sempre o login local no próprio portátil (ecrã e teclado), por isso a
   password do utilizador do Ubuntu também tem de estar guardada.
5. Firewall:

   ```bash
   sudo ufw default deny incoming
   sudo ufw allow from 192.168.1.0/24 to any port 22
   sudo ufw allow from 192.168.1.0/24 to any port 5353 proto udp   # mDNS (ponto 9)
   sudo ufw enable
   ```

6. Manter activo o `unattended-upgrades` (vem ligado por omissão).
7. Bateria:
   - Se existir `/sys/class/power_supply/BAT0/charge_control_end_threshold`,
     escrever `80` para prolongar a vida da bateria. **Neste portátil não
     existe**; o firmware pára sozinho por volta dos 98%. A bateria está a
     63% da capacidade original (`energy_full` / `energy_full_design`).
   - Script que desliga a stack e a máquina de forma limpa quando a
     bateria está a descarregar e abaixo de 20%, em
     `/usr/local/sbin/ledger-battery-guard` (dono `root`, modo `755`):

     ```bash
     #!/usr/bin/env bash
     # Caminhos absolutos: o PATH do cron é só /usr/bin:/bin, e o shutdown
     # está em /usr/sbin.
     BAT=/sys/class/power_supply/BAT0
     if [ "$(cat $BAT/status)" = "Discharging" ] && [ "$(cat $BAT/capacity)" -lt 20 ]; then
       logger -t ledger-battery-guard "bateria a $(cat $BAT/capacity)%: a desligar"
       cd /home/paulo/ledger-hq && /usr/bin/docker compose stop
       /usr/sbin/shutdown -h now
     fi
     ```

     No crontab do **root** (`sudo crontab -e`), porque o `shutdown`
     precisa de root:

     ```
     * * * * * /usr/local/sbin/ledger-battery-guard
     ```

8. Instalar Docker Engine e o plugin Compose a partir do repositório oficial
   da Docker (`docker-ce`, `docker-compose-plugin`; Compose >= 2.24, por
   causa do `!override`). Depois:

   ```bash
   # Rotação de logs: sem isto, os logs dos contentores crescem sem limite.
   echo '{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" } }' \
     | sudo tee /etc/docker/daemon.json
   sudo systemctl restart docker

   # O cron do backup corre `docker compose` sem sudo. O grupo docker
   # equivale a root — aceitável numa máquina com um só administrador.
   sudo usermod -aG docker $USER
   ```

9. mDNS, para a app responder em `paulo-server.local`:

   ```bash
   hostnamectl                        # Static hostname: paulo-server
   sudo apt install -y avahi-daemon   # o Ubuntu Server não o traz
   sudo systemctl enable --now avahi-daemon
   ```

   A regra `ufw` para UDP 5353 está no ponto 5; sem ela, o portátil não
   responde às perguntas mDNS. Testar a partir do Mac:
   `ping -c1 paulo-server.local`.

10. Disco de backups em `/srv/dados`:

    - Em `/etc/fstab`, montar por `UUID=` e com a opção `nofail`, para o
      arranque não ficar bloqueado se o disco faltar.
    - Tornar imutável a pasta de montagem vazia no SSD. Se o disco não
      estiver montado, o `mkdir -p` do `backup.sh` falha em vez de criar a
      pasta no SSD e escrever lá os backups sem aviso; o backup em falta
      aparece no health-report ao fim de um dia.

      ```bash
      sudo umount /srv/dados
      sudo chattr +i /srv/dados
      sudo mount /srv/dados
      findmnt /srv/dados                 # tem de mostrar o disco de 1 TB
      ```

    - Criar a pasta dos backups:

      ```bash
      sudo mkdir /srv/dados/ledger-backups
      sudo chown $USER: /srv/dados/ledger-backups
      chmod 700 /srv/dados/ledger-backups
      ```

      Em exFAT ou NTFS o `chmod` é ignorado. Não é grave, porque os dumps
      estão cifrados com `age`, mas ext4 é preferível.

## 6. Fase 3 — Deploy da stack

**Feito até ao ponto 5.**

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
   # POSTGRES_PASSWORD:  openssl rand -hex 24   (hex, não base64: ver nota abaixo)
   # AUTH_SALT_SECRET:   openssl rand -base64 32
   # Descomentar e preencher:
   # LAN_IP=192.168.1.50
   # LAN_HOSTNAME=paulo-server.local
   # COMPOSE_FILE=docker-compose.yml:docker-compose.lan.yml
   chmod 600 .env
   ```

   A `POSTGRES_PASSWORD` entra tal e qual no `DATABASE_URL` da API
   (`postgresql://user:<password>@postgres:5432/...`). Uma password base64
   pode ter `/`, `+` ou `=`, e um `/` parte o URL: a API falha com
   `P1001: Can't reach database server at ledger:5432`. Hex só tem
   `0-9a-f`.

4. Arrancar (as migrações correm automaticamente no arranque da API):

   ```bash
   docker compose up -d --build
   ```

5. Exportar a raiz da CA e verificar:

   ```bash
   docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./ledger-ca.crt
   curl --cacert ledger-ca.crt https://<LAN_IP>/api/v1/health   # {"status":"ok"}
   ```

   Mudar `LAN_HOSTNAME` mais tarde só exige `docker compose up -d` (recria o
   `web`). O certificado novo vem da mesma CA, que está no volume
   `caddy-data`, por isso a raiz já instalada continua válida. Do Mac:
   `curl --cacert ledger-ca.crt https://paulo-server.local/api/v1/health`.

6. Corrigir as permissões da pasta de anexos (ver `docs/operations.md`):

   ```bash
   docker compose exec -T api sh -c 'stat -c "%a %U" /var/lib/ledger-hq/attachments'
   docker compose exec -T api chmod 700 /var/lib/ledger-hq/attachments
   ```

7. Copiar a raiz da CA para o Mac, para a Fase 4:

   ```bash
   scp <utilizador>@paulo-server.local:ledger-hq/ledger-ca.crt .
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

Endereço por dispositivo: macOS, iOS e Windows 10/11 resolvem `.local`
sem configuração; versões antigas de Android não, e usam
`https://<LAN_IP>`. Cada dispositivo usa **sempre o mesmo endereço**: o
hostname e o IP são origens diferentes, e a PWA, o login e a cache offline do
vault ficam presos ao endereço onde foram instalados. Pela mesma razão, o IP
da reserva DHCP não deve mudar.

A raiz é válida 10 anos; os certificados intermédios e finais são renovados
automaticamente pelo Caddy. Se o volume `caddy-data` se perder, gera-se uma
CA nova e é preciso repetir esta fase em todos os dispositivos.

## 8. Fase 5 — Conta e backups

1. Abrir `https://paulo-server.local` e criar a conta. **Escrever o recovery
   code em papel** e guardá-lo fora do escritório.
2. `age-keygen`: a chave pública vai para `BACKUP_AGE_RECIPIENT` no `.env`;
   a chave privada fica **apenas em papel**, fora do escritório e separada
   do recovery code.
3. Supabase:
   - Criar um projecto e um bucket **privado** (ex.: `ledger-hq`).
   - Em Storage → S3 Connection, gerar access key e secret.
   - No portátil, instalar as ferramentas que o `backup.sh` usa:
     `sudo apt install -y age rclone`.
   - `rclone config` (interactivo, para o secret não ficar no histórico do
     shell) com um remote `supa`: tipo `s3`, provider `Other`, endpoint
     `https://<ref>.supabase.co/storage/v1/s3`, a região indicada na mesma
     página e, nas opções avançadas, `no_check_bucket = true` (o bucket já
     existe).
   - No `.env`: `BACKUP_LOCAL_DIR=/srv/dados/ledger-backups` e
     `BACKUP_REMOTE=supa:ledger-hq`.
   - Testar: `rclone lsd supa:`.
4. Agendar o backup às 03:30 — os crons de faturação e obrigações da API
   correm às 03:00:

   ```bash
   chmod +x docker/backup.sh
   # O cron corre como o utilizador, que não escreve em /var/log: sem este
   # ficheiro criado à partida, o redireccionamento falha e o backup nem corre.
   sudo install -o "$USER" -g "$USER" -m 640 /dev/null /var/log/ledger-hq-backup.log
   crontab -e
   # 30 3 * * * /home/paulo/ledger-hq/docker/backup.sh >> /var/log/ledger-hq-backup.log 2>&1
   ```

   O caminho tem de ser o real. Um placeholder como `/home/<utilizador>/`
   copiado tal e qual é lido pelo `sh` como redireccionamento: a linha
   falha antes de o redireccionamento para o log existir, o log fica vazio e
   o backup nunca corre — foi o que aconteceu até 2026-12-15. Para testar a
   linha exactamente como o cron a corre:

   ```bash
   LINE=$(crontab -l | grep 'docker/backup.sh' | cut -d' ' -f6-)
   env -i PATH=/usr/bin:/bin HOME=$HOME sh -c "$LINE"; echo "exit=$?"
   ```

5. Retenção remota: o `backup.sh` só limpa a cópia local (30 dias). Na
   Supabase os ficheiros acumulam e o plano gratuito tem 1 GB. Acrescentar
   uma limpeza mensal:

   ```bash
   # 0 4 1 * * /usr/bin/rclone delete --min-age 90d supa:ledger-hq >> /var/log/ledger-hq-backup.log 2>&1
   ```

6. **A verificar:** projectos do plano gratuito da Supabase são pausados ao
   fim de 7 dias de inactividade. Não está confirmado que os uploads S3
   diários contem como actividade. Confirmar ao fim de duas semanas; se o
   projecto for pausado, passar para um plano pago ou usar outro destino S3
   (ex.: Backblaze B2).

## 9. Fase 6 — Verificação antes de entrar em produção

**Em curso.** Feitos (2026-12-15): pontos 2 e 3, e a exposição de rede vista
da LAN — só 22, 80 e 443 respondem em `192.168.1.123`; no IPv6 público do
servidor nada responde (o `ufw` só deixa SSH por IPv4 da LAN, e o Docker
publica a app só em IPv4). Por fazer: pontos 1, 4, 5 (bloqueado pela
correcção do modo offline, ramo `fix/offline-query-network-mode`) e 6.

1. Correr `./docker/backup.sh` manualmente e fazer o **restore drill**
   completo descrito em `docs/operations.md`, a partir do ficheiro
   descarregado da Supabase (não só da cópia local). A base tem de ter pelo
   menos um anexo, senão a reconciliação de anexos não prova nada.
2. Confirmar que `GET /api/v1/system/health-report` mostra o último backup
   como `OK`.
3. `sudo reboot` → confirmar que a stack volta sozinha
   (`restart: unless-stopped`), que `findmnt /srv/dados` mostra o disco de
   1 TB e que `paulo-server.local` resolve a partir do Mac.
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
curl --cacert ledger-ca.crt https://paulo-server.local/api/v1/health
```

Rollback: secção "Rollback" de `docs/operations.md`, voltando à tag anterior.
Actualizações com migrações pesadas fazem-se fora do horário de trabalho.
