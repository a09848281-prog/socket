# ビルド・公開・APK取得

## 事前条件

- GAS が /exec URL でデプロイ済み
- Repository Variable GAS_API_URL が登録済み（Android のコンパイル確認だけなら未登録でも実行しますが、生成APKは接続できません）
- Repository Settings → Pages → Source が GitHub Actions
- Android SDK API 36 / Gradle 9.6 / JDK 17 のビルド環境

## Android APK

Build Android APK workflow が成功すると、Artifacts に notification-bridge-debug-apk が作成されます。ZIP を展開して app-debug.apk をテスト端末にインストールしてください。

これはデバッグ署名 APK です。一般公開するリリース版ではありません。公開前には release 署名、署名鍵の安全な管理、実機テストが必要です。Keystore やパスワードを GitHub のソースへ commit しないでください。

## PWA

Deploy PWA to GitHub Pages workflow が pwa/ を公開します。Workflow が Repository Variable GAS_API_URL を読み込み、公開物に pwa/config.js を生成します。config.js は commit しません。

GitHub Pages の HTTPS URL を iPad Safari で開きます。必要に応じて Safari の共有メニューから「ホーム画面に追加」してください。

## リリース前ゲート

1. 両方の Actions workflow が成功
2. GAS の GET health と POST health を確認
3. ペアリング・物理承認・token.issue を確認
4. 通知転送、ACK、ネットワーク断復帰、RemoteInput返信を実機で確認
5. PWA のバックグラウンド休止、Androidのプロセス停止、通知本文の暗号化、資格情報の無効化を確認
6. docs/RELIABILITY.md のすべての必須シナリオを合格

実機テストが未完了の場合は、安定版・本番利用可能とは表示しないでください。
