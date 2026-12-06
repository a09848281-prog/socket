# v1.7.0 ビルド・公開・APK取得

## バージョン

- Notification Bridge：v1.7.0
- Android versionCode：7
- Android versionName：1.7.0
- PWA appVersion：1.7.0
- APK Artifact：notification-bridge-debug-apk（GitHub Actionsで90日保持）

## 事前条件

- GAS が /exec URL でデプロイ済み
- Repository Variable GAS_API_URL が登録済み
- Repository Settings → Pages → Source が GitHub Actions
- Android SDK API 36 / Gradle 9.6 / JDK 17 のビルド環境

## Android APK

Build Android APK workflow が成功すると、Artifacts に notification-bridge-debug-apk が作成されます。ZIPを展開して app-debug.apk をAndroid端末へ移してインストールします。

このAPKはCIが作成するdebug署名ビルドです。Google Play向けのrelease署名APKではありません。署名鍵の安全な管理とrelease署名設定は含みません。

**以前のCI製debug APKから更新する時の注意：** GitHub Actionsの各実行環境ではdebug署名鍵が同じとは限りません。Androidが「署名が一致しない」ため更新を拒否した場合、旧テストアプリをアンインストールしてから新APKをインストールしてください。その場合、Android側に保存された端末資格情報も消えるため、通知アクセス権を再設定し、PWAと再ペアリングしてください。ユーザーデータを残したままの更新ができるとは保証しません。

## PWA

Deploy PWA to GitHub Pages workflow が pwa/ を公開します。WorkflowがRepository Variable GAS_API_URLを読み込み、公開物にpwa/config.jsを生成します。config.jsはcommitしません。

GitHub PagesのHTTPS URLをiPad Safariで開きます。必要に応じてSafariの共有メニューから「ホーム画面に追加」してください。

## GAS更新（利用者側で必要）

v1.6.0では短い11文字のペアリングID、同一要求の再試行、承認の冪等性など、GAS側にも変更があります。GitHub Pagesを更新しただけでは、既存GASは自動更新されません。

1. mainへv1.6.0を反映した後、リポジトリのgas/Code.gsを開いて全文をコピーします。
2. 既存のGoogle Apps ScriptプロジェクトのCode.gsを置き換えて保存します。
3. 「デプロイ」→「デプロイを管理」→既存Webアプリの編集を開き、「新バージョン」を選んでデプロイします。
4. 既存デプロイを編集すれば通常は同じ/exec URLを使い続けられます。GitHubのGAS_API_URLは通常変更不要です。
5. ABLY_API_KEYとSPREADSHEET_IDのScript Propertiesは消去・変更しないでください。

## v1.6.0 追加機能と手動設定

- Androidの「常駐接続を開始（フォアグラウンド）」で転送サービスを開始し、「常駐接続を停止」で停止します。
- Androidの「接続テスト通知を送信」でAbly送信経路を確認できます。
- PWAの「設定」からWeb Pushを有効化・停止できます。iPadではホーム画面に追加したWebアプリを起動し、ボタンを押して通知を許可してください。
- Ably DashboardでPWA用API keyのpush-subscribe capabilityを許可し、Push Ruleを作成してください。設定詳細はSETUP_GAS_ABLY.mdを参照してください。
- v1.6.0のGAS Code.gsに更新し、既存Web Appを新バージョンとして再デプロイしてください。

## 公開後の確認

1. Pages workflowのvalidateとdeployが成功している
2. Android workflowのdebug APK buildが成功している
3. /exec のGET healthが応答する
4. GAS Code.gs更新後に新しい11文字IDのpairing.create / request / approveが動く
5. PWAのQR読取、手入力フォールバック、通知受信、ACK、返信を実機で確認
6. docs/RELIABILITY.mdのシナリオを実機で確認

CI成功はソース構文・テスト・APK生成の合格であり、実機や利用者のGAS / Ably環境での動作保証ではありません。iPad 9 / Android 13の実機確認が終わるまでは、完全無欠・本番安定と表記しないでください。


## GitHub Release

mainへのマージ後、Android Actionsがdebug APKをビルドし、`v1.7.0` タグとGitHub Releaseを作成してAPKを添付します。ReleaseのAPKは個人利用向けdebug署名版です。
