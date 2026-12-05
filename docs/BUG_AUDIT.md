# バグ・未実装箇所の監査

監査対象：a09848281-prog/socket の main を起点にした修正ブランチ fix/setup-and-runtime-stability

## 修正した問題

| 項目 | 元の問題 | 修正 |
|---|---|---|
| PWA IndexedDB | keyPath 付き object store に key を2重指定して DataError になる | keyPath の有無で put の引数を切替 |
| PWA ペアリング | PWAからpairing.requestを送る画面がない | pairing ID・8桁コード入力、状態確認、承認待ちUIを追加 |
| PWA資格情報 | browser storage に資格情報が平文保存される | パスワード由来 AES-GCM で暗号化し、旧版の平文資格情報を初回ロック解除時に暗号化形式へ移行 |
| PWA ID生成 | URL-safe ID の正規表現が読みづらく、エスケープ誤りが起きやすい | replaceAll による Base64URL 変換 |
| Android 起動 | Launcher Activity がない | MainActivity と Launcher intent filter を追加 |
| 通知リスナー | Manifest の exported 設定がシステムバインドに適さない | NotificationListenerService を protected bind permission 付きで宣言 |
| Android保存 | BridgeRepository.enqueue が空実装 | SQLite outbox を追加 |
| Androidデータ保護 | outboxの通知本文が平文保存 | Android Keystore AES-GCM で暗号化 |
| 通知転送 | Ably接続、ACK処理、再送処理が未接続 | BridgeRuntime を追加 |
| 返信 | Android側の返信コマンド処理が未接続 | RemoteInput action を呼び出す処理と commandId の重複防止を追加 |
| GASペアリング | Android側の承認待ち照会APIがない | pairing.pending を追加 |
| GAS保護 | ペアリングコードの推測試行に制限がない | pairing.create / pairing.request にレート制限を追加 |
| CI | Android workflow が廃止済みSDK toolsパッケージを要求し、API 37 SDKも通常チャンネルで取得できなかった | setup-android v4へ更新し、安定版 API 36へ変更。GAS URLはActions Variableから注入 |
| Pages | config.js生成の改行エスケープ、Pages初期設定があいまい | Actions生成処理を修正、Settings → Pagesの指定を説明 |

## まだ確認・対応が必要な項目

1. **ビルドの最終確認：** 修正ブランチの Pull Request で Android Actions が成功するか確認が必要。実機APKの動作は別途確認が必要。
2. **GAS / Ably実通信：** 利用者所有の Ably API key、Spreadsheet ID、GAS deployment が必要なため、こちらの監査環境では実行していない。
3. **PWA CORS：** Apps Script Content Service のリダイレクトを含め、iPad Safari の実ブラウザから POST と token refresh が通ることを確認する必要がある。JSONPやno-corsで認証を回避してはいけない。
4. **バックグラウンド受信：** iOS Safari / PWA がバックグラウンドで休止した場合、Ably realtime接続は切断・停止し得る。FCM/APNsを使わない構成で即時配信は保証しない。
5. **Android OS制約：** 通知アクセス権限、アプリプロセス停止、Doze、省電力制御、再起動後のlistener再接続を実機確認する。
6. **返信対応範囲：** RemoteInputを提供する通知だけ返信可能。通知削除後、期限切れPendingIntent、複数RemoteInput、返信不可アプリを実機確認する。
7. **outbox失敗レコード：** 10回失敗後は failed 状態になる。現状はアプリ画面に failed 一覧・手動再送を出すUIがない。
8. **処理済みcommandの整理：** command重複防止テーブルの古い行を削除する定期整理は未実装。
9. **通知内容の最小化：** 現状は本文をPWAとAndroidのローカル暗号化領域へ保存する。保持期間・削除UIは今後の改善対象。
10. **トークン・ペアリング失効：** 端末失効後の既存Ably tokenの即時無効化、および紛失端末時の運用手順は別途確認が必要。

## リリース判断

このブランチの作業は「実装追加とコード修正」です。CI成功、GAS実通信、iPad / Android実機試験がそろうまでは、完成・本番安定とは判定しません。
