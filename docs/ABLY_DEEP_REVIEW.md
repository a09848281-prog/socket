# Ably・全体コード追加精査レポート（v1.7.0対応状況）

対象リポジトリ：`a09848281-prog/socket`  
対象ブランチ：`fix/v1.6.0-realtime-push`（v1.7.0候補）  
レビュー基準コミット：`9fc115bdfc2a1f064974b8a949a664965b837dad`  
作成日：2026-12-05

## 判定の前提

これはコード静的レビューです。実際のAndroid 13端末、iPad 9、利用者のGAS/Sheets、Ablyアプリに対する通信試験は行っていません。以下の「コード上で確認」は実コードに存在する処理・不足を確認したという意味であり、実機で配送失敗を再現したという意味ではありません。

既存の `BUG_AUDIT_100.md` は100項目ありますが、内訳は「コード上の欠陥・不足55項目」と「実機・外部サービスでの未検証試験45項目」です。100件すべてを確定バグと呼ぶことはできません。この追加レビューでは、そこに含まれていない点を重点的に記録します。

## 追加で確認した指摘

| ID | 重要度 | ファイル・箇所 | 確認内容 / 影響 |
|---:|---|---|---|
| A-01 | 高 | `BridgeRuntime.kt / flushOutbox()` | `channel.publish(message)` の完了結果を待たず、その直後に `pushAttempted` を保存しACK待ちへ移している。Ably Java SDKには `publish(Message, CompletionListener)` の完了通知APIがある。非同期Publishが失敗した場合でもPush済み扱いになり、後続再送からPush payloadが外れる可能性がある。 |
| A-02 | 中 | `BridgeRuntime.kt / publishReplyResult()` | `reply.result` のPublish完了・失敗を確認せず、例外も握りつぶす。結果メッセージが送れなければPWAの返信表示が「結果待ち」のまま残る。RemoteInputの再実行を防ぐ仕組みと、結果通知の再送は分離すべき。 |
| A-03 | 高 | `BridgeRuntime.kt` | AndroidのACK/commands購読は登録しているが、チャネルの状態変更・`errorReason`を監視していない。Ably connectionがconnectedでもACKや返信チャネルだけattach失敗する状況を十分に診断できず、返信・ACKが止まる可能性がある。 |
| A-04 | 中 | `BridgeRuntime.kt / push payload`、`sw.js` | Pushの `tag` に一意な `eventId` を使っている。Android側は同じ通知の更新ごとに新しいeventIdを発行するため、同一通知の更新がiPad通知センターで別々の通知として積み上がる可能性がある。通知単位の安定した識別子を使うべき。 |
| A-05 | 中 | `NotificationRelayService.kt`、`sw.js` | Androidの `notification.removed` は通常メッセージとして送られるだけでPush payloadを付けていなかった。Safariはsilent pushをサポートしないため、Pushで無言に閉じる実装も不可。v1.7.0では同じtagの通知を一般的な削除済み表示へ置き換える。 |
| A-06 | 中 | `sw.js / notificationclick` | `clients.matchAll()` の戻り値から最初のwindowを無条件にfocusしている。同じorigin配下に別のGitHub Pagesアプリが開いていると、Notification Bridgeではないページをfocusする可能性がある。registration.scope配下のURLに限定する必要がある。 |
| A-07 | 中 | `pwa/app.js / updatePushSettingsUI()` | Web Push有効状態をIndexedDBの `pushEnabled` とブラウザー権限だけで判定している。ブラウザー側のPush登録やAbly channel subscriptionが消えていても「有効」と表示する可能性がある。実登録との照合が必要。 |
| A-08 | 高 | `gas/Code.gs / pairing.create`、`upsertDevice_()` | 公開GASのpairing.createは、レート制限キーがリクエスト側指定のandroidDeviceId。攻撃者はIDを変えて制限を回避でき、無関係なPairing行を増やせる。全体・送信元単位の制限や古い未承認行の整理がないため、Sheets容量・GAS実行枠を消費されるリスクがある。 |
| A-09 | 中 | `gas/Code.gs / pairing.pending, pairing.status` | 公開POSTで呼べる状態照会に全体レート制限がない。特にpairing.pendingはPairingシート全体を行ごとに読み込むため、連続リクエストでApps Script実行時間・Sheets読み取り枠を消費されるおそれがある。 |
| A-10 | 中 | `gas/Code.gs / expirePairings_(), pendingPairing_()` | 古い失効Pairing行を削除せず、期限更新・検索を行単位のgetRangeで繰り返す。長期運用でシート行数が増えるほど遅くなり、実行時間制限に近づく。配列一括読み書きと保存期間を決めた整理が必要。 |
| A-11 | 中 | `pwa/app.js / gasRequest()` | GAS呼び出しにAbortController等のタイムアウトがない。ペアリング要求・状態照会がネットワーク待ちのまま終了しない場合、逐次ポーリングも次回実行へ進まず、画面が待ち状態のままになる。 |
| A-12 | 中 | `MainActivity.kt / onDestroy()` | 2秒周期で再登録する `diagnosticTask` をonDestroyでremoveCallbacksしていない。Activity再生成・画面回転時に古いRunnableがActivity/Viewを保持し続け、画面更新処理が残る可能性がある。 |
| A-13 | 中 | `RelayForegroundService.kt / start()` | `foregroundEnabled=true` を保存してから `startForegroundService()` を呼ぶ。OSに起動を拒否された場合などにフラグだけtrueで残り、次回NotificationListener接続時にFGSが動いていないのにBridgeRuntimeを開始する可能性がある。開始失敗時にフラグを戻す必要がある。 |
| A-14 | 中 | `gas/Code.gs / requestPairing_()` | 再試行の冪等判定は `pending_approval` のみ。PWAの要求応答が失われ、その間にAndroid承認まで完了した場合、同じPWAからの再要求は `pairing_unavailable` になる可能性がある。approved状態も同じPWA資格情報に限り成功として扱う方が安全。 |
| A-15 | 中 | `pwa/app.js / enableWebPush()`、再ペアリング処理 | 再ペアリング時に旧namespaceのPush channel subscriptionを解除する処理が見当たらない。以前のAndroid端末・旧channelが有効なままだと、古い端末からのPushが残る可能性がある。旧端末を明示的にrevokeし、旧channel購読を解除する手順が必要。 |

## Ablyまわりの評価

### 良い点

- GASがAbly API keyを保持し、Android/PWAには短時間のtokenを発行する構成。
- Android/PWAのtoken capabilityは役割ごと・namespaceごとに分けている。
- PWA tokenの `push-subscribe` はペア固有のnotifications channelに限定されている。
- PWAの `channel.subscribe()` Promise rejectionを監視し、notifications / ACK attach失敗を状態表示している。
- PWAの45秒ローカル待機timeoutだけではRealtime clientを閉じず、SDKの自動再接続を継続させる。
- Android outboxはAbly connectionがconnectedでない間に再試行回数を消費しない。

### 最優先で直すべき項目

1. A-01：Android Publishの完了通知を受けてからPush送信済み状態を保存する。
2. A-03：AndroidのACK/commands channel状態とerrorReasonを監視し、channel単位の失敗を診断する。
3. A-04 / A-05：同一通知の更新はOS通知を置換し、削除イベントは元本文を一般的な削除済み表示へ置換する。
4. A-08 / A-09 / A-10：公開GASのペアリングAPIに全体レート制限を設け、Sheets行を整理する。
5. A-15：再ペアリング時の旧端末revokeとPush subscription解除を設計する。

## テスト不足

現状のNodeテストはプロトコルとRealtime接続待機・channel attach rejectionが中心です。次の自動テストはありません。

- Android SDKのPublish success / error callbackを使ったOutbox状態遷移
- Publishが非同期失敗したときにPush flagが誤ってtrueにならないこと
- reply.resultのPublish失敗・再送
- Android ACK / commands channel attach failure
- 同じnotificationKeyの更新でPush tagが同じになること
- notification.removed後にService Workerが元の通知本文を同じtagの一般的な削除済み表示へ置換すること
- Push registration消失後に画面が有効表示しないこと
- scope外のwindowをnotificationclickがfocusしないこと
- GASの全体レート制限とPairing行数上限
- GAS通信timeout時にUIが復帰すること
- Activity再生成後に古いdiagnosticTaskが残らないこと
- FGS起動失敗時にforegroundEnabledがfalseへ戻ること

## 参照したAbly仕様

- Realtime Channel API（JavaのPublish完了通知、channel errorReason/state）：https://ably.com/docs/api/realtime-sdk/channels
- Push publish仕様（Push rule・channel subscription・extras.pushの3条件）：https://ably.com/docs/push/publish
- Capability仕様：https://ably.com/docs/auth/capabilities

## リリース判定

PR #4のCIは通過していますが、これはコンパイル・静的検査・Nodeテストの成功です。Ably実配送、Android 13のForeground Service継続、iPad 9のWeb Push、GAS実環境の負荷・再ペアリングは未検証です。A-01、A-03、A-04、A-05、A-08、A-15を解消・確認するまでは、Pushの安定動作を保証できる状態とは判定しません。

 
## v1.7.0での対応状況

| ID | 対応 | 残る確認 |
|---:|---|---|
| A-01 | Ably Publish Callbackで成功時のみPush済み・ACK待ちを保存。失敗時はOutboxへ戻す | Android実機とAbly Pushログで配送確認 |
| A-02 | reply.resultもCallbackでPublishし、失敗時に最大5回再送 | プロセス停止をまたぐ永続再送は未実装 |
| A-03 | Androidの通知・ACK・返信3チャネルのstate/reasonを監視 | 失敗注入による復旧試験 |
| A-04 | Push tagを安定notificationKeyへ変更 | 同一通知の更新をiPad実機で確認 |
| A-05 | notification.removedにdismiss control Pushを付け、Service Workerで同じtagの通知を削除済み表示へ置き換える（Safariはsilent push非対応） | iPadOSの通知センターで実機確認 |
| A-06 | notificationclickは同一originかつService Worker scope内だけfocus | iPadで複数タブ・別アプリを開いた試験 |
| A-07 | PWA設定画面がブラウザーのPush subscriptionも確認 | Ablyサーバー側channel登録を照合する実機試験 |
| A-08 | ペアリング作成にグローバル＋Android ID単位のレート制限、Pairing行数上限 | 大量・並列リクエスト試験 |
| A-09 | pending/statusなどの状態照会に全体レート制限 | GASの同時実行・上限試験 |
| A-10 | Pairingシートを一括読み書きし、古い履歴を整理 | 大量行数での実行時間測定 |
| A-11 | PWA GAS fetchに20秒timeout | 実ネットワーク断での画面復帰確認 |
| A-12 | MainActivity.onDestroyでdiagnosticTaskを解除 | Activity再生成・画面回転 |
| A-13 | FGS起動失敗時にforegroundEnabledを戻す | OSによる起動拒否・権限拒否試験 |
| A-14 | 同一PWAのpairing.requestはapproved後も冪等応答 | 応答消失を含むGAS実環境試験 |
| A-15 | 新pairing.request前に旧Push subscriptionの解除を実行 | 解除不能・オフライン時の再ペアリング試験 |

A-02の返信結果はメモリ内の最大5回再送であり、Androidプロセス終了後の永続保証はありません。A-07もブラウザー側登録の存在確認で、Ablyサーバー側に有効なchannel push registrationがあることを単独では証明しません。

## v1.7.0の通信回帰テスト

- Realtime接続timeout後に再接続してもchannel subscribe/listenerが重複しない
- Namespace変更時は旧Realtime clientを閉じ、新namespaceで再配線する
- Web Push更新は同一notificationKeyのtagを使う
- dismiss制御Pushは同tag通知を一般的な削除済み表示へ置換し、Safariのvisible push条件を満たす
- notificationclickはscope内windowをfocusし、scope外windowを選ばない

実機のAbly publish callback、Push配送、GAS token refresh、iPadOSバックグラウンド状態はCIでは再現できないため、リリース後の受入試験として残す。

 
### A-16: Safariのsilent push制約（追加で発見）
- WebKitはWeb Push subscriptionを `userVisibleOnly: true` として扱い、受信したpushごとにService Workerがユーザー可視通知を表示することを要求する。Safariはsilent pushをサポートしない。
- そのため、削除イベントを `getNotifications().close()` だけで処理する方式はPush購読の維持に適さない。
- v1.7.0では同じtagで元通知を一般的な「Android側で通知が削除されました」へ置き換え、ユーザー可視条件を満たしつつ、元の通知本文を残さない。
- 自動テストはgeneric notice表示を確認する。iPad実機で通知挙動を確認する必要がある。
