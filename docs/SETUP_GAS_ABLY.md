# セットアップ手順（GAS・Sheets・Ably・Android・PWA）

この手順は v1.7.3 のコードに対応します。順番どおり設定してください。Ably の秘密鍵を GitHub、Android、PWA に置いてはいけません。

## 全体の流れ

1. Ably でアプリと API key を作成
2. Google スプレッドシートを作成
3. GAS にコードとスクリプトプロパティを設定
4. GAS を Web アプリとして公開
5. GitHub に GAS URL の Repository Variable を登録
6. GitHub Pages を有効化し、PWA を公開
7. Android APK をビルドしてインストール
8. Android と PWA をペアリング

## 1. Ably の設定

1. Ably Dashboard にログインします（https://ably.com/）。
2. アプリを新規作成します。
3. アプリの API Keys から API key を作成します。
4. API key は GAS からトークンを発行する用途だけに使います。
5. GASがペア単位の権限制限付きtokenを作るため、API key側の最大capabilityに `*` リソースの `publish`、`subscribe`、`push-subscribe` を許可してください。これはGAS内にだけ保管するサーバーキーの上限権限です。実際にAndroid/PWAへ発行する短期tokenは、GASが `bridge.<UUID>.notifications`、`.commands`、`.acks` の各チャネルに必要な権限だけを付けます。Ablyのwildcardはコロン区切りのsegmentで評価されるため、ドット区切りのnamespaceには `bridge:*` では一致しません。
6. API key 全体（Dashboard が表示する完全な値）を控え、安全な場所に保管します。

**禁止：** API key を PWA 設定ファイル、Android の BuildConfig、local.properties、GitHub の通常ファイル、QR コードへ書かないでください。端末には GAS が発行する有効期限 15 分の Ably token だけが渡ります。

## 2. Google スプレッドシートの設定

1. Google Sheets（https://sheets.google.com/）で空白のスプレッドシートを作成します。
2. 名前を Notification Bridge Control にします。
3. URL の /d/ と /edit の間にある文字列をスプレッドシート ID として控えます。
4. シートは空のままで構いません。GAS が初回呼び出し時に Devices と Pairing を自動作成します。

保存されるのは端末ID、資格情報の SHA-256 ハッシュ、ペアリング状態、有効期限、チャネル namespace などです。通知本文や返信本文は Sheets に書き込みません。スプレッドシートの共有相手は自分だけにしてください。

## 3. Google Apps Script（GAS）の設定

1. Google Apps Script（https://script.google.com/）を開き、「新しいプロジェクト」を作成します。
2. Code.gs の中身を削除して、GitHub の gas/Code.gs の全内容を貼り付けます。
3. 左側の「プロジェクトの設定」を開き、「appsscript.json マニフェスト ファイルをエディタで表示する」を有効にします。
4. 表示された appsscript.json を gas/appsscript.json と同じ内容にします。タイムゾーンは Asia/Tokyo、ランタイムは V8 です。
5. 「プロジェクトの設定」→「スクリプト プロパティ」に次の2つを登録します。

| プロパティ | 値 |
|---|---|
| ABLY_API_KEY | 手順1で取得した Ably API key 全体 |
| SPREADSHEET_ID | 手順2で控えたスプレッドシート ID |

6. 保存します。

GAS の doGet は稼働確認用 JSON を返します。まだデプロイしていない場合は次の手順に進みます。

## 4. GAS を Web アプリとしてデプロイ

1. 右上の「デプロイ」→「新しいデプロイ」を選択します。
2. 種類を「ウェブアプリ」にします。
3. 実行ユーザーは「自分」にします。
4. アクセスできるユーザーは、GitHub Pages の iPad Safari と Android アプリからアクセス可能な設定にします。通常は「全員（Anyone）」が必要です。
5. 「デプロイ」を押して、Google の認可を完了します。
6. 表示された URL の末尾が /exec であることを確認し、その URL をコピーします。/dev URL は使いません。

GAS を後から修正した場合は、保存だけでなく「デプロイを管理」から新しいバージョンへ更新してください。

### GAS の簡易確認

ブラウザで /exec URL を開き、次のような JSON が表示されることを確認します。

> {"ok":true,"service":"notification-bridge","version":2}

これは GET の稼働確認です。Sheets と Ably の接続や、PWA からの POST が成功したことまでは意味しません。

### 4-1. 今回の更新コードを既存GASへ反映する場合

v1.7.0では短い11文字のペアリングID、pairing.requestの再試行、pairing.approveの冪等性などを扱うため、GAS側の処理も変更しています。既に古い版のGASをデプロイ済みの場合、GitHub側だけを更新しても短いIDは拒否されます。

1. v1.7.0の変更をmainへ反映した後、GitHubの `gas/Code.gs` を開き、全文をコピーします。
2. 既存のGoogle Apps Scriptプロジェクトを開き、Code.gsを新しい内容に置き換えて保存します。
3. 「デプロイ」→「デプロイを管理」から既存Webアプリの編集を開き、「バージョン」を「新バージョン」にしてデプロイします。
4. 既存デプロイを更新すれば、通常は同じ `/exec` URLを継続利用できます。GitHubの `GAS_API_URL` を変更する必要はありません。
5. ブラウザーで既存の `/exec` URLを開き、`{"ok":true,"service":"notification-bridge","version":2}` が返ることを確認します。

Ably API keyやSpreadsheet IDのスクリプトプロパティは変更しません。GAS側では公開APIのレート制限、Pairing行数上限、期限切れ履歴の整理を追加しています。秘密鍵をGitHubやQRコードへコピーしないでください。

## 5. GitHub の設定（GAS URL はここに一度だけ登録）

1. socket リポジトリ（https://github.com/a09848281-prog/socket）を開きます。
2. 「Settings」→「Secrets and variables」→「Actions」→「Variables」を開きます。
3. 「New repository variable」を押します。
4. Name に GAS_API_URL、Value に手順4の /exec URL を入力して保存します。

これは API key や秘密鍵ではなく接続先 URL です。同じ変数を PWA 公開ワークフローと Android APK ビルドワークフローが読み取ります。利用者が PWA の画面で GAS URL を入力することはありません。

## 6. GitHub Pages の設定と PWA 公開

1. リポジトリの「Settings」→「Pages」を開きます。
2. Build and deployment の Source を GitHub Actions に設定します。
3. v1.7.0の変更をmainに反映した後、pwa/ または Pages workflow が更新されると公開ワークフローが動きます。
4. 「Actions」→「Deploy PWA to GitHub Pages」の最新実行が成功することを確認します。
5. ワークフローが作った HTTPS の Pages URL を開きます。

Pages workflow は Repository Variable GAS_API_URL から pwa/config.js を自動生成します。config.js は生成物で、GitHub へコミットしません。pwa/config.example.js はローカル確認用のサンプルです。

初回に Pages を有効にしていないと actions/configure-pages で失敗します。先に手順6-2を行ってください。

## 7. Web Push の設定（v1.7.0）

Web Push を使う場合のみ必要です。通常の PWA 表示中に Ably で通知一覧を更新するだけなら、ブラウザー通知の許可は不要です。PWAを閉じている間に iPad の通知センターへ表示するには、Web Push の許可と登録が必要です。

### Ably Dashboard 側

1. Ably Dashboard で対象アプリの API Keys を開き、GASが使うAPI keyに `push-subscribe` をリソース `*` で許可します。これはAPI keyが発行できるtokenの上限です。GASがPWAへ発行する短期tokenは、ペアごとの `bridge.<ID>.notifications` チャンネルだけに `push-subscribe` を付けるように制限しています。API key側に許可されていないcapabilityはtoken側で追加できません。
2. 対象アプリの Rules で新しい rule を作り、match expression を `*` にして Push notifications を有効にします。
3. `*` は Ably の全 channel に一致します。現在の channel 名は `bridge.<UUID>.notifications` のようにドット区切りで、Ably の rule のワイルドカードはコロン区切りの segment で判定されます。そのため `bridge:*` では一致しません。今回の実装では通知作成と通知削除イベントにPush payloadを付けます。削除イベントは同じtagのOS通知を一般的な削除済み表示へ置き換えます。SafariはサイレントPushをサポートしないため、削除時もユーザーに見える通知として扱います。`*` rule は全 channel を対象にする点に注意してください。
4. 既存の Ably API key は削除・再発行せず、必要な capability だけを確認・追加してください。

### iPad 側

1. iPad の Safari で GitHub Pages の PWA を開きます。
2. 共有メニューから「ホーム画面に追加」を実行します。
3. ホーム画面に追加された Notification Bridge アイコンから PWA を起動します。Safari の通常タブではなく、ホーム画面の Web アプリで操作します。
4. PWA の「設定」を開き、「Web Push を有効にする」を押します。
5. 通知許可の確認が表示されたら「許可」を選びます。許可後、Ably がブラウザー登録と `notifications` channel への push 購読を行います。
6. 「Web Push 有効」と表示されたら登録完了です。停止したい場合は同じ設定内の「Web Push を停止する」を押します。

iPadOS 16.4 以降の Web Push はホーム画面に追加した Web アプリで利用します。通知プレビューには通知タイトル・本文が表示されるため、ロック画面でも内容を隠したい場合は Web Push を停止してください。PWA 内のパスワードロックは、OS の通知プレビューまでは隠しません。

### 通知の届き方

- PWAを開いているとき：Ably Realtime 経由で通知一覧に追加します。Web Push の許可は必須ではありません。
- PWAを閉じている／バックグラウンドで停止しているとき：Ably Web Push が OS の通知機構を通じて通知を表示します。ネットワーク、ブラウザー、OS の設定によって遅延・不達があり得るため、即時性を絶対保証するものではありません。
- Web Push の解除は PWA の「Web Push を停止する」で行います。iPad の「通知を許可」自体を拒否または OS 設定でオフにした場合、PWA の通常の Ably 受信には影響しませんが、OS 通知は表示されません。

## 8. Android フォアグラウンド常駐の開始・停止（v1.7.0）

1. Android で Notification Bridge を開き、通知へのアクセスを許可します。
2. Android 13 以降では、常駐状態を通知欄に表示するための通知許可も求められます。拒否してもフォアグラウンドサービスは起動できますが、常駐通知は通知欄で見えず、タスクマネージャー側の表示になります。
3. Android と iPad をペアリングした後、「常駐接続を開始（フォアグラウンド）」を押します。
4. 「通知転送サービスが動作中」という常駐通知が出ます。停止したいときはアプリに戻り「常駐接続を停止」を押します。
5. 「接続テスト通知を送信」を押すと、テスト通知を Ably 経由で PWA に送ります。PWAを開いている場合は通知一覧、Web Push を有効にしていれば OS 通知にも届くことを確認します。

フォアグラウンドサービスは Android のバックグラウンド制限を緩和しますが、端末メーカー独自の省電力制御、強制停止、通信断、通知アクセス権の解除まで回避するものではありません。設定画面から停止すると Ably 接続も停止し、Android のローカル送信キューは保持して次回起動時に再送します。

## 9. Android APK のビルドとインストール

### GitHub Actions から取得する方法（簡単）

1. リポジトリの「Actions」を開きます。
2. 「Build Android APK」の最新の成功した実行を選びます。
3. Artifacts から notification-bridge-debug-apk をダウンロードします。
4. ZIP を展開して app-debug.apk を Android スマートフォンへ移します。
5. Android の設定で、必要に応じてこの APK のインストールを許可してインストールします。

Android workflow は安定版の Android SDK API 36 を使い、APK Artifactは90日保持します。v1.7.0はversionCode 7 / versionName 1.7.0です。Android workflow も Repository Variable GAS_API_URL を読み込みます。未登録の場合はコンパイル確認用 APK を警告付きで作成しますが、接続先が空なのでペアリングはできません。実際に使う APK を作る前に必ず変数を登録し、Actions を再実行してください。

### Android Studio でローカルビルドする方法

1. Android Studio でリポジトリ内の android/ フォルダを開きます。
2. Android Studio が作成した android/local.properties を開きます。
3. 既にある sdk.dir=... は消さず、次の行を追加します。

> GAS_API_URL=https://script.google.com/macros/s/あなたのデプロイID/exec

4. Gradle Sync を行い、Build → Build APK(s) を実行します。

local.properties は Git 管理対象外です。Ably API key はここにも入れません。

## 10. PWAの初回起動とパスワード設定

1. iPad の Safari で GitHub Pages URL を開きます。
2. 初回画面で保護方法を選びます。
   - **パスワードを設定する：** 8文字以上のパスワードを2回入力します。次回起動時にパスワードが必要です。
   - **パスワードを使わない：** 入力不要で自動起動します。後から設定画面でパスワードを追加できます。
3. 起動後の「パスワード設定」から、パスワードの変更または解除ができます。保存済み通知とPWA認証情報は新しい鍵で再暗号化します。
4. パスワードを有効にした場合、「ロック」を押すか、PWAをバックグラウンドへ移すと、通知タイトル・本文・送信元を画面から消し、Ably Realtime接続も停止します。再び開くと同じパスワードで解除します。Web Pushを有効にしている場合は、登録済みのOS通知経路は別に残るため、ロック中も通知プレビューに本文が表示される場合があります。画面ロック中に通知内容を見せたくない場合は、先にWeb Pushを停止してください。

**注意：** パスワードなしモードでは、自動起動のための鍵を同じブラウザーのIndexedDBに保存します。端末内の同じブラウザープロファイルへアクセスできる人に対する保護にはなりません。通知内容を他人から守りたい場合はパスワードを有効にしてください。パスワードを忘れると暗号化データは復元できません。解除できない場合は、ロック画面の「パスワードを忘れた場合（端末データを初期化）」を押して確認ダイアログで同意すると、このiPadの通知履歴・端末ID・保存資格情報・ペアリング情報を削除して最初から設定できます。初期化後はAndroidから再ペアリングしてください。Google Sheetsに残った旧端末行は自動削除されませんが、消去した旧資格情報では認証できません。

## 11. Android と PWA の初回ペアリング

1. Android アプリを開き、「通知へのアクセスを設定」を押します。
2. Android の「通知へのアクセス」で Notification Bridge を許可し、アプリへ戻ります。
3. Android アプリで「ペアリングを開始」を押します。
4. Android画面に短いペアリングID、8桁コード、QRコードが表示されます。IDは11文字で、有効期限は10分です。
5. iPad のPWAで「QRコードをカメラで読み取る」を押し、カメラ利用を許可してAndroid画面のQRコードを読み取ります。
6. カメラを使えない場合は、短いIDと8桁コードを手入力できます。
7. iPadに表示された「このPWAの端末ID」と、Androidに表示された「Web端末ID」が一致していることを確認します。
8. 一致している場合だけ、Androidで「このWeb端末を承認する」を押します。
9. 両方の画面で接続状態を確認します。

QRコードには一時的なペアリングIDと8桁コードだけを格納します。Ably API key、端末資格情報、通知本文は含めません。QRコードは一度限りの短期情報として扱い、他人に見せないでください。QRの読み取りにはjsQR 1.4.0（Apache-2.0）をCDNから読み込みます。カメラ画像はブラウザー内でデコードし、画像データをGASへ送信しません。

## 12. 動作確認

v1.7.0の自動チェックにはNodeのプロトコルテストと複数ファイル整合性チェックが含まれます。これはiPad/Androidの実機テストの代わりにはなりません。監査で確認した30項目と未確認事項はdocs/BUG_AUDIT.mdを参照してください。

最初は個人情報を含まないテスト通知で確認します。

- Android から PWA へ通知タイトル・本文が表示される
- Android 側のネットワークを一時切断して復帰すると通知が再送される
- PWAを手動ロックまたはバックグラウンドにすると通知タイトル・本文・送信元が消え、Ably接続も停止する。解除後に再接続する
- Android画面のQRコードをiPadのカメラで読み取り、ID・8桁コードの手入力なしでペアリング要求できる
- パスワード変更・解除後も保存済み通知と端末資格情報を読み出せる
- PWA の返信欄は、元通知に RemoteInput がある場合だけ表示される
- 返信後、Android 側で対象通知のネイティブ返信が実行される
- 返信先通知が既に消えている場合は notification_missing 等の結果になり、アプリがクラッシュしない

## 13. よくあるエラー

| 症状 | 確認点 |
|---|---|
| server_misconfigured | GAS Script Properties の ABLY_API_KEY / SPREADSHEET_ID |
| token_unavailable | Ably API key、キーの capability、Ably の利用状態 |
| device_not_found | ペアリング承認が完了しているか |
| authentication_failed | 古い PWA データや端末資格情報を使っていないか |
| PWAで GAS 接続エラー | Repository Variable、/exec URL、Apps Script の公開範囲、Safari のネットワーク/CORS |
| Pages workflow が失敗 | Settings → Pages の Source が GitHub Actions か、GAS_API_URL が登録済みか |
| APK workflow が失敗 | Android SDK API 36、Gradle / Kotlin / AGP のビルドログ |

Apps Script の Content Service はリダイレクトします。PWA の実ブラウザから POST が成功することを確認してください。CORS エラーを回避するために no-cors を使ったり、資格情報・トークンを JSONP で返したりしないでください。CORS が通らない場合は、資格情報を安全に検証できる CORS 対応の認証 API が別途必要です。

## セキュリティと制限

- Ably API key は GAS の Script Properties にだけ保存します。
- Sheets は本人の Google アカウントだけに共有します。
- Android の資格情報と outbox の通知本文は Android Keystore 鍵で暗号化します。
- PWAの資格情報と通知本文はAES-GCMでIndexedDBに暗号化保存します。パスワードモードではパスワード由来の鍵、パスワードなしモードではIndexedDBに保存したランダム鍵を使います。パスワードなしモードは同じブラウザープロファイルへのアクセスに対する保護ではありません。パスワードを忘れると暗号化データを復元できません。
- iPad Safari / PWA がバックグラウンドで休止・終了すると Ably 接続も止まる可能性があります。FCM / APNs のプッシュ通知は使っておらず、即時配信の保証はありません。
- Android の RemoteInput がない通知は、PWA から返信できません。

セットアップ完了後も docs/BUG_AUDIT.md と docs/RELIABILITY.md の確認を行ってください。


## 10. v1.7.2 認証エラーの確認

PWAに「Client configured authentication provider request failed」と表示された場合は、v1.7.2で表示される診断コードを確認してください。Ablyが隠していたGAS側の認証エラーを分けて表示します。

| 診断コード | 意味 | 対応 |
|---|---|---|
| GAS_authentication_failed | 保存済み端末認証情報が一致しない | Androidと再ペアリング |
| GAS_device_not_found | Devicesシートに端末がない | Androidと再ペアリング |
| GAS_device_revoked | 端末が解除済み | Androidと再ペアリング |
| GAS_server_misconfigured | GAS Script Propertiesが不足 | ABLY_API_KEY と SPREADSHEET_ID を確認 |
| GAS_ably_http_401 | AblyがAPIキーを拒否 | API key名・secretを確認 |
| GAS_ably_http_403 | Ablyが権限不足で拒否 | API key capabilityと対象Ablyアプリを確認 |
| GAS_ably_http_400 | Ablyがトークン要求を拒否 | capabilityと要求内容を確認 |
| GAS_ably_http_429 | Ably側の要求上限 | 時間をおいて再接続 |
| GAS_ably_transport_error | GASからAblyへの外部通信失敗 | Apps Scriptの実行数でエラーを確認 |
| GAS_NETWORK_ERROR | iPadからGASへ到達できない | ネット接続とGAS /exec URLを確認 |
| GAS_TIMEOUT_20S | GAS応答が20秒を超えた | Apps Scriptの実行数とサービス状態を確認 |
| GAS_RESPONSE_NOT_JSON | GASがJSON以外を返した | Webアプリの/exec URLとデプロイを確認 |

v1.7.2ではGASコードも変更されています。GitHubのmainに反映された後、最新の gas/Code.gs をApps Scriptへ貼り付け、デプロイを管理 → 編集 → 新バージョン → デプロイを実行してください。既存の/exec URLは通常そのまま維持できます。APIキーやtokenそのものは、画面・チャット・ログに貼らないでください。

## 11. v1.7.3 認証待ち時間の修正

v1.7.3ではAblyの認証コールバック待ち時間を25秒にし、PWAからGASへの最大20秒の通信待ちより先にAblyが打ち切らないようにしました。Android側もGAS接続15秒・応答読み取り20秒に対して、Ably接続待ち時間を45秒にしています。

v1.7.2でGAS/Code.gsのエラー診断処理も変更しています。まだ更新していなければ、mainの gas/Code.gs をApps Scriptへ反映し、「デプロイを管理」→編集→「新バージョン」→「デプロイ」で更新してください。既存の/exec URLは通常変わりません。AblyのAPIキーやtokenをチャットで共有しないでください。
