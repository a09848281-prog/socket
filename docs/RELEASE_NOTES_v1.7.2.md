# Notification Bridge v1.7.2

## Ably認証エラーの診断改善
- Ablyの包括的な「Client configured authentication provider request failed」だけでなく、GASの認証コールバック内部で起きた具体的なエラーコードをPWA画面に表示します。
- GASへの通信失敗、タイムアウト、JSON不正、端末認証不一致、端末解除、Ably APIキー拒否、権限エラー、レート制限をPWA画面で分けて表示します。
- Android側のAbly TokenCallbackでも、GASトークン発行の失敗コードを端末の接続診断欄に残し、Ablyの包括的なエラーだけになることを防ぎます。
- Ablyへ渡す前にトークン文字列と有効期限を検証し、不正な応答を明示的なエラーとして扱います。
- GASはAblyトークンAPIのHTTP状態コードを安全な診断コードとして返します。APIキー、レスポンス本文、トークンは画面やログへ出しません。
- 認証コールバック失敗を回帰テストで確認します。

## バージョン
- Android versionName: 1.7.2
- Android versionCode: 9
- PWA appVersion: 1.7.2
- Service Worker cache: v11

## セットアップへの影響
- PWAとAndroidの更新はGitHub Actionsから配布します。
- **GAS/Code.gsも変更しています。** GASへ新しいCode.gsを貼り付け、Apps Scriptで新しいバージョンとして再デプロイしてください。通常は既存の/exec URLを維持できます。
- Google Sheetsの列構成変更はありません。
- Ably API keyの再作成は不要です。HTTP 400/401/403が出る場合は診断コードに従って既存キーの設定を確認してください。

## 検証上の注意
- CIでJavaScript回帰テスト、静的整合性検査、Android APKビルドを実行します。
- Android 13 / iPad 9の実機接続、ユーザーのGAS/Sheets/Ably環境、実通知配送は別途受入試験が必要です。
- 本版は認証障害の原因を特定しやすくする改善であり、商用サービスとしてのSLA・負荷耐性・法令適合・本番署名を保証するものではありません。
- APKは引き続きdebug署名です。
