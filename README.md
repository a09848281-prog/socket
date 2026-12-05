# Android Notification Bridge

Android に届いた通知を、ペアリングした PWA へリアルタイム転送する個人利用向けプロジェクトです。PWA からは、元の Android 通知に返信用 RemoteInput アクションが存在する場合に限り、Android のネイティブ返信処理を呼び出します。

## 現在の実装

- GAS：端末ペアリング、Android 側の物理承認、資格情報検証、Ably 短命トークン発行
- Google Sheets：端末情報とペアリング状態の管理（通知本文・返信本文は保存しない）
- Android：NotificationListenerService、Android Keystore による資格情報・送信待ちデータ暗号化、SQLite outbox、ACK 再送、RemoteInput 返信
- PWA：パスワード任意設定・変更・解除、IndexedDB暗号化保存、ロック時の通知非表示、カメラQRペアリング、Ably受信、返信要求
- GitHub Actions：Android debug APK のビルド、PWA の GitHub Pages 公開

**このブランチの修正は実装・ビルド確認中です。実端末での Android・iPad の全シナリオや、ユーザーの GAS / Ably アカウントを使った実通信はまだ検証されていません。** リリース済み・本番動作保証済みとは扱わないでください。

## セットアップ

初回セットアップは docs/SETUP_GAS_ABLY.md に沿って行ってください。

1. Ably アプリと API key を作成する
2. Google Sheets を作成する
3. GAS に gas/Code.gs と gas/appsscript.json を設定し、Web アプリとしてデプロイする
4. GitHub Repository Variables に GAS_API_URL を登録する
5. GitHub Pages を GitHub Actions で有効化する
6. Android APK を Actions から取得してインストールする
7. Android と PWA をペアリングする

## ディレクトリ

- android/ — Android アプリ
- pwa/ — PWA
- gas/ — Google Apps Script
- docs/ — セットアップ、設計、監査、テスト手順

## 重要な制約

- Ably API key は GAS の Script Properties だけに置きます。APK、PWA、GitHub へ入れません。
- GAS URL は GitHub Actions の Repository Variable と Android のローカルビルド設定に入れます。画面で利用者が入力する方式ではありません。
- PWA は起動中に Ably のリアルタイム接続を維持する方式です。iPad の Safari / PWA がバックグラウンドで停止・休止した場合、即時受信は保証されません。FCM や APNs によるプッシュ通知は実装していません。
- Web から返信できるのは Android 通知に RemoteInput アクションが含まれる場合だけです。
- 通知本文・送信者情報は個人情報になり得ます。接続先端末、GitHub 公開範囲、Google アカウント共有範囲を確認してください。
