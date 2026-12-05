# GAS と Ably の設定手順

この手順を完了するまでは、実運用を開始しないでください。API キー、端末資格情報、通知本文、返信本文を GitHub に保存してはいけません。

## 1. Ably を作成する

1. [Ably dashboard](https://ably.com/) でアプリを 1 つ作成します。
2. API key を 1 つ作成します。これは GAS 専用です。
3. キーにはトークン発行に必要な権限だけを与えます。端末側の権限はこのキーではなく、GAS が発行する短命トークンで絞り込みます。
4. キー全体（appId.keyId:keySecret）をコピーし、安全な場所に一時保管します。PWA、APK、GitHub、QR コード、スクリーンショットへ入れてはいけません。

Ably では API キーを持つ信頼済みサーバーが、能力（channel と操作）を限定したトークンをデバイスへ渡す方式が推奨されています。クライアント側へ API キーを置かないでください。

## 2. Google Sheets を準備する

1. 新しいスプレッドシートを作り、名前を Notification Bridge Control にします。
2. URL 内のスプレッドシート ID を控えます。
3. シートは空でも構いません。初回の GAS 呼び出しで Devices と Pairing が作成されます。
4. このシートには資格情報のハッシュと端末状態だけが入ります。通知本文・返信本文は書き込みません。

## 3. GAS をデプロイする

1. [Apps Script](https://script.google.com/) で「新しいプロジェクト」を作ります。
2. このリポジトリの gas/Code.gs を貼り付け、gas/appsscript.json の内容をプロジェクト設定のマニフェストへ反映します。
3. 「プロジェクトの設定」→「スクリプト プロパティ」に次を作成します。

| プロパティ | 値 |
|---|---|
| ABLY_API_KEY | Ably からコピーしたキー全体 |
| SPREADSHEET_ID | 手順 2 のスプレッドシート ID |

4. 「デプロイ」→「新しいデプロイ」→ 種類を「ウェブアプリ」にします。
5. 実行ユーザーは自分にします。アクセス対象は、Android と GitHub Pages の PWA から到達できる必要があります。公開範囲を広げる場合も、端末資格情報を所持するペア済み端末だけがトークンを得られることを前提にします。
6. 初回は認可を完了し、/exec URL を取得します。/dev は編集者用テスト URL なので、アプリには使いません。

GAS の Content Service はリダイレクトされるため、HTTP クライアントはリダイレクトに追従する必要があります。GitHub Pages の実ブラウザでトークン取得を必ずテストしてください。CORS が通らない環境では、トークンを JSONP で返してはいけません。JSONP は資格情報を第三者サイトへ露出させ得るため、CORS を明示的に制御できる認証プロキシへ切り替えてください。

## 4. ペアリング時に生成する値

Android と PWA は各自の端末内で暗号学的乱数を生成します。端末資格情報は平文のまま Sheet に送らず、サーバーへは SHA-256 ハッシュだけを送ります。

| 値 | 生成元 | 用途 |
|---|---|---|
| pairingId | Android | 128 bit 以上の URL-safe ID |
| code | Android | 表示する 8 桁コード。QR にはこれと pairingId だけ |
| approvalSecret | Android | QR へ入れない。Android の物理的な承認で送る |
| androidCredential | Android | 256 bit。安全な端末ストレージに保存 |
| pwaCredential | PWA | 256 bit。ロック鍵で暗号化して IndexedDB に保存 |

呼び出し順は次のとおりです。

1. Android → pairing.create（code、approvalSecret、androidCredential は SHA-256 にして送信）
2. PWA → pairing.request（QR の pairingId + code、pwaCredential の SHA-256）
3. Android の画面に PWA の要求を示し、ユーザーが確認してから Android → pairing.approve
4. PWA → pairing.status（pwaCredential を提示）
5. 両端末 → token.issue（deviceId と credential を TLS 経由で提示）

Android は承認前に、表示されたペアリング ID が自分の PWA の画面と一致することを確認してください。

## 5. Ably のチャンネルと権限

GAS は承認時にランダムな namespace を生成します。例えば bridge.0123...abcd です。固定の端末名やメールアドレスをチャンネル名に使いません。

| 端末 | publish | subscribe |
|---|---|---|
| Android | notifications, acks, sync | notifications, commands, acks, sync |
| PWA | commands, acks, sync | notifications, acks, sync |

token.issue は 15 分のトークンを返します。Ably SDK は authCallback を使うと期限前にトークンを更新できます。トークンを一度だけ固定して接続しないでください。

## 6. PWA と Android の設定

PWA の pwa/config.example.js を config.js として配備し、gasApiUrl に /exec URL を設定します。これは秘密値ではありません。

Android はビルド構成（ローカルの local.properties または CI のシークレット）へ同じ URL を設定します。APK やソースへ Ably API key を追加してはいけません。

## 7. リリース前テスト

- GAS の health をブラウザで開き、JSON が返ること
- 期限切れまたは使用済みコードが拒否されること
- 誤った credential で token.issue が失敗すること
- 15 分を越えた接続でトークン更新後も通知が届くこと
- Android の物理承認なしでは PWA が namespace を得られないこと
- Wi-Fi 切断・復帰でイベントが二重表示も欠落もしないこと

## 参照

- [Ably Token auth](https://ably.com/docs/auth/token?lang=javascript)
- [Ably TokenRequest specification](https://ably.com/docs/api/token-request-spec)
- [Apps Script web apps](https://developers.google.com/apps-script/guides/web)
- [Apps Script PropertiesService](https://developers.google.com/apps-script/reference/properties/properties-service)
- [Apps Script LockService](https://developers.google.com/apps-script/reference/lock/lock-service)