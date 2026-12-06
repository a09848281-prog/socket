# Android Notification Bridge

Android に届いた通知を、ペアリングした PWA へリアルタイム転送する個人利用向けプロジェクトです。現在のコードバージョンは v1.7.3（Android versionCode 10）です。PWA からは、元の Android 通知に返信用 RemoteInput アクションが存在する場合に限り、Android のネイティブ返信処理を呼び出します。

## 現在の実装

- GAS：端末ペアリング、Android 側の物理承認、資格情報検証、Ably 短命トークン発行
- Google Sheets：端末情報とペアリング状態の管理（通知本文・返信本文は保存しない）
- Android：NotificationListenerService、Android Keystore による資格情報・送信待ちデータ暗号化、SQLite outbox、ACK 再送、RemoteInput 返信
- PWA：パスワード任意設定・変更・解除、IndexedDB暗号化保存、ロック時の通知非表示、カメラQRペアリング、Ably受信、返信要求
- GitHub Actions：Android debug APKのビルド（Artifact 90日保持）、PWAのGitHub Pages公開、コード監査テスト

**検証上の注意：** 自動テストとCIビルドはコード検査です。iPad 9 / Android 13の実機全シナリオ、利用者のGAS / Sheets / Ablyを使った実通信は未確認です。debug署名APKであり、Play Store向けのrelease署名版ではありません。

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
- PWA は起動中に Ably のリアルタイム接続を維持する方式です。iPad の Safari / PWA がバックグラウンドで停止・休止した場合、即時受信は保証されません。FCM / APNsは使わず、バックグラウンド通知はAbly Web Pushを使用します。iPadOSのWeb Push条件とOS制限による遅延・不達はあり得ます。
- Web から返信できるのは Android 通知に RemoteInput アクションが含まれる場合だけです。
- 通知本文・送信者情報は個人情報になり得ます。接続先端末、GitHub 公開範囲、Google アカウント共有範囲を確認してください。


## v1.7.0 通信信頼性の改善

- Android：ユーザーが開始・停止できる常駐フォアグラウンドサービス。接続状態と失敗理由を表示し、テスト通知を送信できます。
- PWA：Ably Web Push の有効化・停止を設定に追加。iPadではホーム画面に追加したWebアプリから通知を許可します。
- PWAの設定とペアリング設定を折りたたみ表示に変更。
- AndroidのAbly Publishは完了コールバックで成否を確認し、成功時のみ送信済み状態を確定。
- Androidの通知・ACK・返信チャンネルごとにstateと失敗理由を監視。
- PWAの再接続時に重複購読を防ぎ、通知更新・削除をWeb Pushへ反映。
- GASの公開APIにレート制限とPairingシートの整理を追加。

Android 13 / iPad 9の実機、ユーザーのGAS / Sheets / Ably環境での配送試験は別途必要です。CI成功だけで実配送済みとは判定しません。


## v1.7.1 iPad Web Push許可処理の修正

- iPadOSで通知許可ポップアップが出ない問題に対し、ユーザーのボタン操作直後に `Notification.requestPermission()` を同期的に呼び出してからAblyの非同期Push登録を開始するよう修正。
- Ably接続・通知チャンネルの準備状態を許可要求の前に確認し、準備未完了のまま不要な許可ダイアログを表示しないよう変更。
- Push登録失敗時、状態表示の再描画で原因メッセージが消えないよう修正。
- Service Workerキャッシュを更新して古いPWAコードが残る可能性を低減。
- GAS API、スプレッドシート構成、Ably APIキー自体の変更はありません。GASの再デプロイは不要です。

iPad 9での通知許可・Push配送は、公開後に実機で最終確認が必要です。


## v1.7.2 認証エラー診断
Ablyの「Client configured authentication provider request failed」だけでは原因が分からない問題に対し、PWAにGAS/Ablyの安全な診断コードを表示します。GASも更新されているため、v1.7.2へ更新後は gas/Code.gs をApps Scriptに反映して新バージョンとして再デプロイしてください。詳細は docs/RELEASE_NOTES_v1.7.2.md と docs/SETUP_GAS_ABLY.md を参照してください。

## 商用化の準備状況
現時点ではdebug署名APKで、実機E2E・負荷試験・第三者セキュリティ試験・法務確認・運用監視・SLAは未完了です。商用公開前の作業と判定は docs/COMMERCIAL_READINESS.md を参照してください。

## v1.7.3 認証待ち時間の整合
Ably JS SDKの認証コールバック待ち時間を25秒、AndroidのAbly接続待ち時間を45秒に設定し、GASへの最大応答待ち時間より先にAblyが失敗扱いにする可能性を減らしました。詳細は docs/RELEASE_NOTES_v1.7.3.md を参照してください。
