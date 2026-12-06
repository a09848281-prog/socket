# Notification Bridge v1.7.3

## 認証コールバックのタイムアウト不整合を修正
- Ably JS SDKの認証コールバック待機時間を25秒に設定しました。PWAのGAS token.issue通信上限20秒より先にAbly側がタイムアウトする競合を避けます。
- AndroidのAblyリアルタイム接続要求タイムアウトを45秒に設定しました。GAS通信の接続15秒＋応答読み取り20秒の設定に余裕を持たせます。
- v1.7.2の認証診断（PWA/Androidの診断コード表示、GAS→AblyトークンHTTPエラー分類）を含みます。

## バージョン
- Android versionName: 1.7.3
- Android versionCode: 10
- PWA appVersion: 1.7.3
- Service Worker cache: v12

## セットアップへの影響
- PWAとAndroidの更新はGitHub Actionsから配布します。
- v1.7.2で変更したGAS/Code.gsは引き続き必要です。まだ反映していない場合は、最新のgas/Code.gsをApps Scriptへ貼り付け、新しいバージョンとして再デプロイしてください。通常は既存の/exec URLを維持できます。
- v1.7.3自体ではGASコードやGoogle Sheets列構成の追加変更はありません。
- Ably API keyの再作成は不要です。

## 検証上の注意
- CIでJavaScript回帰テスト、静的整合性検査、Android APKビルドを実行します。
- Android 13 / iPad 9の実機接続、利用者のGAS/Sheets/Ably環境、実通知配送は別途受入試験が必要です。
- 本版は認証失敗の可能性を減らし診断を改善するものですが、商用サービスとしてのSLA・負荷耐性・法令適合・正式署名を保証しません。
- APKはdebug署名です。