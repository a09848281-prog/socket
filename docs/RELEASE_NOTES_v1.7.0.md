# Notification Bridge v1.7.0

## 通信の信頼性改善
- AndroidのAbly Publishを完了コールバック方式へ変更。AblyがPublishを受理した場合だけ送信済み状態を保存し、失敗はOutboxへ戻して再試行します。
- Androidの通知・ACK・返信チャンネルのstateと失敗理由を個別に監視します。
- PWAの接続待ちタイムアウト後に再接続操作を繰り返しても、同じAblyクライアントへ購読リスナーが重複追加されないよう修正しました。
- GASの公開ペアリング・トークンAPIに全体レート制限を追加し、Pairingシートの読み取り・期限整理を一括処理に変更しました。

## Web Push改善
- 同じAndroid通知の更新はiPadのOS通知を置き換え、通知が削除されたときは同じtagのOS通知を一般的な削除済み表示へ置き換え、元の通知内容を残しません。SafariではサイレントPushが使えないため、削除イベントもユーザーに見える通知として表示します。
- 通知クリック時、同一originの別アプリではなくNotification BridgeのService Worker scope内だけを開きます。
- PWAのPush表示は保存フラグだけで判断せず、ブラウザーのPush subscriptionも確認します。
- 別端末への再ペアリング要求前に、現在の端末のPush購読解除を試みます。

## Android改善
- Foreground Serviceの起動に失敗した場合、常駐有効フラグを元に戻します。
- Activity終了時に接続診断用Handlerの定期処理を解除します。

## バージョン
- Android versionName: 1.7.0
- Android versionCode: 7
- PWA appVersion: 1.7.0

## 公開手順の注意
- GitHub Pagesはmainへの反映後にActionsが自動公開します。Android APKはGitHub Releaseへ添付します。
- GASは利用者のGoogleアカウント上の既存Webアプリへ自動反映できません。`gas/Code.gs` を既存Apps Scriptへ貼り替え、Webアプリを新バージョンとして再デプロイしてください。通常は既存 `/exec` URLを継続利用できます。

## 制約・検証状況
- APKは個人利用向けdebug署名です。Play Store向けrelease署名ビルドではありません。
- GitHub Actionsのテスト・ビルドは実行しますが、利用者のAndroid 13 / iPad 9 / Ably / GAS環境での実配送は実機確認が必要です。
- Web PushはiPadOS 16.4以降のホーム画面追加Webアプリでの利用を前提にしています。OS・ネットワークの制約による遅延や不達は保証できません。
