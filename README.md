# gamen-kyoyu

秘密URLで参加する、ブラウザ向けの画面共有サービスです。最大30人が参加し、最大4画面を同時に共有できます。

## Local development

Node.js 24、npm 11が必要です。

```bash
npm install
npm run dev
```

`http://localhost:5173`を開きます。ローカルではmediasoupが`0.0.0.0`を通知するため、同一マシン上のブラウザで確認してください。別端末から試す場合は`.env`の`MEDIASOUP_ANNOUNCED_IP`に到達可能なIPを設定します。

## Docker Compose

Docker EngineとDocker Composeが必要です。以下は単一マシンへHTTPSで配備する手順です。

### 1. 環境変数

```bash
cp .env.example .env
openssl rand -hex 32
```

出力された値を`.env`の`TURN_SECRET`へ設定します。合わせて以下を実際のホスト名・公開IPへ変更します。

- `PUBLIC_ORIGIN`: ブラウザから開くURL。例: `https://share.example.com`
- `MEDIASOUP_ANNOUNCED_IP`: クライアントから到達できるサーバーの公開IP
- `TURN_URLS`: TURNサーバーの公開ホスト名またはIP
- `TURN_REALM`: TURNサーバーのホスト名またはIP
- `TURN_EXTERNAL_IP`: TURNサーバーの公開IP

`.env`には秘密値が含まれるためGitへ追加しないでください。

### 2. TLS証明書

公開環境では、`PUBLIC_ORIGIN`のホスト名に対して発行された証明書を配置します。

```bash
mkdir -p certs
cp /path/to/fullchain.pem certs/fullchain.pem
cp /path/to/privkey.pem certs/privkey.pem
chmod 644 certs/fullchain.pem
chmod 600 certs/privkey.pem
```

検証用に自己署名証明書を作る場合:

```bash
mkdir -p certs
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 825 \
  -subj "/CN=SERVER_IP" \
  -addext "subjectAltName=IP:SERVER_IP,IP:127.0.0.1,DNS:localhost" \
  -addext "keyUsage=digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout certs/privkey.pem \
  -out certs/fullchain.pem
chmod 600 certs/privkey.pem
chmod 644 certs/fullchain.pem
```

`SERVER_IP`は実際のIPへ置き換えます。自己署名証明書では、各ブラウザまたはOSで証明書を信頼する設定が必要です。

### 3. ポート

ファイアウォールとクラウド側のセキュリティ設定で以下を許可します。

| 用途 | プロトコル | ポート |
| --- | --- | --- |
| HTTP/HTTPS | TCP | `80`, `443` |
| mediasoup | TCP/UDP | `20000-20100` |
| TURN/STUN | TCP/UDP | `3478` |
| TURN over TLS | TCP | `5349` |
| TURN relay | UDP | `49160-49200` |

### 4. 起動と確認

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs -f gateway server turn
```

ブラウザで`PUBLIC_ORIGIN`を開きます。APIのみ確認する場合:

```bash
curl -k https://SERVER_IP/api/health
```

正常時は`{"ok":true}`が返ります。信頼済み証明書を使う場合、`curl`の`-k`は不要です。

### 5. 更新と停止

```bash
# コード更新後の再構築
docker compose up -d --build

# 停止
docker compose stop

# コンテナとネットワークを削除
docker compose down
```

単一VM・メモリ内ルーム管理のため、サーバー再起動時に既存ルームは終了します。空室になったルームは5分後に無効化されます。

## Commands

```bash
npm run typecheck
npm test
npm run build
```
