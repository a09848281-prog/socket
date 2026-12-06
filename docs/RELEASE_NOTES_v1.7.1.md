# Notification Bridge v1.7.1

## iPad Web Push 許可処理の修正
- 通知許可ポップアップが表示されない問題に対し、PWAの有効化ボタンを押した直後、非同期処理より前に `Notification.requestPermission()` を呼び出します。
- 通知許可が「許可」になった後にAbly Push SDKの端末登録と通知チャンネル購読を実行します。
- Ably接続・Pushプラグイン・通知チャンネルの準備状態を事前確認し、準備できていない場合は許可ダイアログを先に出さないようにします。
- Ably側のPush登録や購読が失敗したとき、画面の状態更新で具体的なエラー表示が消えないよう修正します。
- 新しいヘルパーに対する許可要求順序・拒否・ダイアログ取消しの回帰テストを追加します。

## キャッシュ・バージョン
- Service Workerキャッシュをv10へ更新し、古いPWAスクリプトが残らないようにします。
- Android versionName: 1.7.1
- Android versionCode: 8
- PWA appVersion: 1.7.1

## セットアップへの影響
- GAS APIとGoogle Sheetsのデータ構造に変更はありません。GASのコード貼り替え・再デプロイは不要です。
- Ably API key自体の再作成は不要です。既存のPush権限とPush Rule設定をそのまま使用します。
- GitHub Pagesはmainへの反映後に自動公開し、Android APKはGitHub Releaseへ添付します。

## 検証上の注意
- CIではJavaScript構文・回帰テスト・静的整合性チェックとAndroid APKビルドを実行します。
- iPad 9 / iPadOS実機での許可ポップアップ表示、Ably登録、実際の通知配送は公開後の実機テストが必要です。自動テストだけで実機配送完了とは判定しません。
- APKは個人利用向けdebug署名です。
