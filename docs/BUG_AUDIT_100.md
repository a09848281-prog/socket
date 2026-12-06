# v1.7.0 100項目バグ・障害監査台帳

対象：main v1.5.1 と v1.6.0 修正ブランチ
監査方法：コード静的レビュー、関数間のデータフロー確認、Ably公式仕様・Android仕様との照合
重要：100件すべてが実機で再現した「確定バグ」という意味ではない。#1–55 はコード上で確認した欠陥・不足・互換性問題。#56–100 は実機・外部サービス環境で再現確認が必要な故障候補／受入試験項目として分けている。未検証を「修正済み」とは数えない。

## A. v1.5.1 までにコード上で確認した不具合（#1–30）

従来の静的監査で確認し、修正した30項目。詳細・修正内容は BUG_AUDIT.md を参照。

| # | 確認内容 | 状態 |
|---:|---|---|
| 1 | IndexedDB keyPath付き通知ストアのputキー二重指定 | 修正済み |
| 2 | PWA資格情報の平文保存経路 | 修正済み |
| 3 | ロック中に通知DOM・件数が残る経路 | 修正済み |
| 4 | QR読取からペアリング要求へ進めない | 修正済み |
| 5 | Android短縮IDをGASが拒否 | 修正済み |
| 6 | pending_approvalの期限切れ後の残留 | 修正済み |
| 7 | 同一Androidに有効QRを複数発行 | 修正済み |
| 8 | pairing.requestの応答消失後に再試行できない | 修正済み |
| 9 | pairing.approveの応答消失後に再試行できない | 修正済み |
| 10 | GAS pending照会とシート書込みの競合 | 修正済み |
| 11 | 期限切れ要求が過去の承認済み状態を隠す | 修正済み |
| 12 | 通知アクセス権を部分一致で検査 | 修正済み |
| 13 | 通知アクセス権なしでペアリング開始 | 修正済み |
| 14 | QR quiet zone不足 | 修正済み |
| 15 | QR復元画面の改行表示 | 修正済み |
| 16 | ペアリングポーリングの重複実行 | 修正済み |
| 17 | ロック中の非同期処理が古い状態を書き戻す | 修正済み |
| 18 | ロック時に通知内容が一時的に残る | 修正済み |
| 19 | QR画像取得例外でカメラが残る | 修正済み |
| 20 | QRの連続読取で要求が重複する | 修正済み |
| 21 | Ably接続前に接続済み扱いする | 接続待機を追加。ただし旧タイムアウト設計は#31 |
| 22 | Service Workerが他アプリのCacheまで削除 | 修正済み |
| 23 | 古いconfig.jsが返る | 修正済み |
| 24 | 通知削除後に受信済みIDが消える | 修正済み |
| 25 | 古いcreatedで削除済み通知が復活する | 修正済み |
| 26 | 通知created/removedの到着順が逆転 | revision判定を追加 |
| 27 | PWA通知履歴が無制限に増える | 上限・期限整理を追加 |
| 28 | Android通知の表示名がpackage名だけ | 修正済み |
| 29 | EXTRA_TEXT_LINESの表示形式 | 修正済み |
| 30 | 通知本文が大きすぎる | 長さ上限を追加 |

## B. v1.5.1ソースで追加確認した欠陥・不足（#31–55）

| # | 確認内容 | v1.6.0での対応 |
|---:|---|---|
| 31 | PWAのAbly接続待機が20秒で失敗し、catch側でAbly clientをcloseして自動再接続まで止める | 待機タイムアウトでclientを破棄せず、状態を表示 |
| 32 | 20秒エラーがネットワーク/GAS設定だけを疑わせ、Ably認証・SDK・チャネル等の原因を識別できない | GAS/Ablyの個別エラー情報を表示 |
| 33 | Android Ably初期化例外をcatchで握りつぶし、画面に理由が出ない | connectionState / lastConnectionErrorを追加 |
| 34 | NotificationListenerService切断時にAblyを止めるだけで再バインド要求がない | requestRebindを追加 |
| 35 | Androidの転送プロセスをユーザーがフォアグラウンドサービスとして維持する機能がない | 明示操作で起動するForeground Serviceを追加 |
| 36 | 常駐転送をアプリ画面から停止する機能がない | 停止ボタンとstopServiceを追加 |
| 37 | 常駐中かどうかがAndroid通知欄に表示されない | ongoing foreground notificationを追加 |
| 38 | PWA HTMLにAbly Pushプラグインがロードされていない | v2 Push CDNを追加 |
| 39 | PWAでブラウザーPush登録を行う処理がない | push.activateを追加 |
| 40 | PWAブラウザーが通知channelのPush購読をしていない | channel.push.subscribeDeviceを追加 |
| 41 | GASのPWA tokenにpush-subscribe capabilityがない | ペアごとのnotifications channelに限定して追加 |
| 42 | Androidが通常のAbly messageしか送り、extras.pushを付けていない | created通知にPush payloadを追加 |
| 43 | Service Workerがpushイベントを受けて通知表示しない | pushイベントとshowNotificationを追加 |
| 44 | 通知タップ時にPWAを開く処理がない | notificationclickを追加 |
| 45 | 通知許可が必要か・現在の許可状態が分からない | 設定画面に権限状態と操作を追加 |
| 46 | 設定画面とペアリング設定が常時大きく表示される | details/summaryで折りたたみ |
| 47 | AndroidからAbly経由でPWAへの通知到達を単独確認する操作がない | 合成テスト通知を追加 |
| 48 | Androidの接続失敗理由を画面で確認できない | 状態・理由の表示を追加 |
| 49 | PWAがAbly接続状態のreasonを利用者へ見せない | 接続状態と理由を表示 |
| 50 | Web Pushの有効化・停止操作がない | 有効化・停止を追加 |
| 51 | PWAをバックグラウンドにするとパスワードモードがロック処理でAblyを閉じ、リアルタイム接続を止める | 画面ロックは維持し、独立したWeb Push経路を追加 |
| 52 | Web Pushを使う場合の通知プレビューがロック画面に出る可能性をUIで説明していない | Push設定にプライバシー注意書きを追加 |
| 53 | iPadのホーム画面追加Webアプリでのみ許可ダイアログを出せる制約がUIにない | 非standalone時に手順を表示 |
| 54 | Ably channel Push ruleの設定不足を検知できず、登録だけ済んでPushが届かない状態になり得る | セットアップ文書にPush rule設定・確認を追加 |
| 55 | iPadOSの一時ユーザー操作（user activation）を失った後に通知許可を要求する可能性 | tap直後にpush.activateを呼ぶ順序に変更 |

## C. 実機・Ably/GAS環境で未再現の故障候補（#56–100）

次の項目は、現時点でバグと断定していない。リリース判定前に確認する。

| # | 故障候補・検査内容 | 判定に必要な試験 |
|---:|---|---|
| 56 | GAS token.issueが401/403相当で失敗 | GAS応答コードとAbly認証エラーを照合 |
| 57 | 15分token期限切れ後のPWA自動更新 | 15分超の接続継続 |
| 58 | AndroidとPWAの同時再接続でGAS token rate limitに到達 | 短時間のネットワーク断・復帰 |
| 59 | Wi-Fiからモバイル回線へ切替時にAblyが復帰しない | 回線切替を複数回 |
| 60 | 2分を超える切断でAblyのcontinuityが失われる | 2分以上オフライン後の復帰 |
| 61 | Ably notifications channelのattach失敗がconnection connectedと別に起きる | channel stateとattach errorを確認 |
| 62 | commands / acks channelだけがfailedになる | channelごとに切断・復旧試験 |
| 63 | connectionがconnectingのまま45秒を超える | DNS遮断・通信制限時の状態表示 |
| 64 | 再接続ボタンの連打で古いclientの結果が反映される | 連続タップ・遅延環境 |
| 65 | Web Push有効化を連打して複数登録が作られる | ボタン連打・画面再表示 |
| 66 | パスワードロック後もPush登録が残ることを利用者が理解できない | ロック中にPushを受信して確認 |
| 67 | PWAデータ削除後にAbly側の古いBrowser registrationが残る | Safariサイトデータ削除後の登録一覧 |
| 68 | OS設定で通知許可を後から取り消した際、IndexedDBのpushEnabled値が古い | 設定変更後のPWA再起動 |
| 69 | Web Push許可を拒否した後、再許可する導線が分かりにくい | 拒否・OS設定変更・再起動 |
| 70 | Push.activate成功後、channel push subscribeだけ失敗する | Ably登録一覧とchannel subscriptionを別々に確認 |
| 71 | Service Worker更新中にPushイベントが古いWorkerへ配送される | PWAアップデート直後のPush |
| 72 | GitHub PagesのサブパスでService Worker scopeが想定外になる | 実際のPages URLで登録scopeを確認 |
| 73 | Push payloadのdata/eventIdが欠落し通知tagが付かない | Ably Pushログのpayload検査 |
| 74 | OS通知クリックで既存PWAが正しくfocusされない | iPadでPWA起動中・終了中の両方 |
| 75 | 元Android通知が消えた後もiPadのOS通知が残る | notification.removed後の通知センターを確認 |
| 76 | Ably再送・Push再配送でOS通知が重複する | 同一eventIdを再送し通知tagを確認 |
| 77 | 長文や絵文字の通知本文がPush payloadで欠ける | 文字種・長さ別に通知を送る |
| 78 | 通知本文がロック画面プレビューに表示される | iPadの通知プレビュー設定別に確認 |
| 79 | オフライン中にWeb Push停止操作をした場合、解除要求がAblyへ届かない | オフラインで停止・オンライン復帰 |
| 80 | ホーム画面追加前のiPad SafariでPushボタンが誤動作する | Safariタブで有効化操作 |
| 81 | iPadOSが16.4未満の場合にPush非対応表示が適切か | 対応OS・非対応OSで試験 |
| 82 | iPad設定アプリで通知が無効のときにPWAが誤って有効表示する | OS側で拒否・無効にして再起動 |
| 83 | Safariのサイトデータ消去で通知履歴・登録状態の一部だけが残る | 履歴/サイトデータを個別に消去 |
| 84 | Ably/GAS/CDNのドメインが学校・会社Wi-Fi等で遮断される | 別ネットワーク・DNSで試験 |
| 85 | Ably CDN停止・読込失敗時に画面が診断可能か | CDNを遮断して起動 |
| 86 | jsQR CDN停止時に手入力ペアリングへ移れるか | CDN遮断でQRボタンを操作 |
| 87 | GitHub Pages公開物にconfig.jsが入らずPWA起動失敗 | Pages artifactの内容確認 |
| 88 | GASを更新したが古いデプロイURL/バージョンを使う | /execのversionと実コードを照合 |
| 89 | GAS Script PropertiesのABLY_API_KEY / SPREADSHEET_ID欠落 | Script Propertiesを意図的に誤設定 |
| 90 | Sheets列名・列順が不正でpairing/tokenが失敗 | シートスキーマの破損試験 |
| 91 | GAS ScriptLock競合・待機時間切れ | ペアリング要求を並列送信 |
| 92 | Sheetsの行数増加でdevice_/findRow_が遅くなる | 大量の端末・期限切れペアリング行を用意 |
| 93 | CacheService rate limitの同時更新競合 | 同一deviceIdで並列token.issue |
| 94 | ペアリング10分期限境界でAndroid/PWAの表示が食い違う | 期限直前・直後に承認 |
| 95 | 端末時計のずれでexpiresAt判定が不一致 | AndroidとiPadの時計をずらして試験 |
| 96 | Android強制停止・OS再起動後にNotificationListenerが自動復旧しない | force stop / reboot後の権限と接続 |
| 97 | Galaxy系省電力設定がForeground Serviceやネットワークを制限する | 未制限/最適化/制限設定で比較 |
| 98 | Android 14以降のspecialUse FGS要件や通知権限で起動できない | API 34以上の実機で開始・停止 |
| 99 | Google Play配布時にspecialUse FGS用途の審査要件を満たせない | Play Consoleポリシー確認。現状は個人用debug APK |
| 100 | debug署名APKの更新・release署名切替で既存インストールと衝突する | 署名情報・versionCode・上書き更新を確認 |

## v1.7.0で行った変更と残る判定

- Ably接続待機は45秒の診断待機に変更し、ローカルタイムアウトだけでclientをcloseしない。
- Android側は接続stateと最後のreasonを記録する。OutboxはAbly connected前に送信試行を消費しない。
- Androidにはユーザーが開始・停止するspecialUse Foreground Serviceを追加する。強制停止・端末メーカー省電力制御を突破する機能ではない。
- PWAにはAbly Web Push activation/channel subscription/deactivation、Service Worker通知表示、通知クリック処理を追加する。
- Push通知を受けるには、Ably DashboardでAPI keyのpush-subscribe capabilityとPush有効Rule、GAS更新、iPadホーム画面Webアプリでの通知許可が必要。
- 実機試験は未実施。CI成功は実機のPush到達・バックグラウンド継続を証明しない。

**リリース判定：** Android 13実機とiPad 9実機で、#56–100のうちPush/接続/FGS関連の必須項目を通過するまで安定版とは判定しない。


## 追加の再点検（PR #4作業中）

- PWA v2 `channel.subscribe()` が返すattach Promiseを旧コードが無視していた。通知チャネルやACKチャネルだけがattach失敗した場合に、未処理Promise rejectionとなり、全体のAbly接続状態だけでは理由を区別できなかった。v1.6.0ではPromiseをcatchし、`notifications_attach_failed` / `acks_attach_failed` として表示する。
- PWA tokenに全channel向け`push-subscribe`を追加していたため、必要な権限を超えていた。v1.6.0ではペア固有の`<namespace>.notifications`のみに絞った。API key側の`*`はトークン発行上限として必要だが、発行されるtokenは単一channel scope。
- Androidの診断表示にconnectionだけでなくnotifications / ACK / commands channelのstateを併記し、publish失敗理由も表示する。

 
## v1.7.0 追加修正（通信・Push重点）

| 指摘 | 対応 | 検証 |
|---|---|---|
| Ably Publish完了前にPush送信済み扱いとなる | Android `publish(Message, Callback)` を使用し、成功後にPush状態とACK期限を保存。失敗はOutboxへ戻す | Android CIでコンパイル確認が必要。実通信は実機必須 |
| Android ACK / commands channelの失敗を見落とす | 3チャネルのstate/reasonを購読して診断表示 | 実チャネル障害注入は未実施 |
| 再接続操作でPWA購読が重複する | namespace単位で接続・購読配線を一度だけ実行 | Node回帰テスト追加 |
| 通知更新のPushが別々に蓄積する | OS通知tagをAndroid notificationKeyに統一 | Service Worker回帰テスト追加 |
| Android側で削除した通知がOS通知センターに残る | dismiss制御Pushで同じtagの通知を一般的な削除済み表示へ置換 | Service Worker回帰テスト追加。iPad実機未確認 |
| 通知タップで同origin別アプリを開く | Service Worker scope内のwindowのみfocus | Service Worker回帰テスト追加 |
| GAS公開APIがIDを変えてレート制限を回避できる | グローバル＋端末/要求単位のレート制限とPairing行数上限を追加 | GAS実環境の負荷・同時実行は未検証 |
| Pairingシートの行数増加による遅延 | 一括読み取り・一括書き込み・30日超の古い履歴整理 | 大量データ負荷試験は未実施 |
| GAS呼び出しが無期限待機する | PWA側に20秒 timeout | ネットワーク遮断試験はCI外 |
| Android Activity終了後も診断Handlerが残る | onDestroyで定期Runnableを解除 | 実機回転試験未実施 |
| FGS起動失敗後に有効フラグだけ残る | 起動失敗時にforegroundEnabled=falseへ戻す | Android実機の拒否試験未実施 |
| 再ペアリング後に旧Pushが残る | 新しいpairing.request前に旧channelのPush解除を試みる | Ably Dashboardの登録状態確認は実機必須 |

100項目のうち#56–100は依然として現地環境・物理端末で必要な試験です。CI合格だけで通信成功・バックグラウンド配送を保証しません。

 
### 追加発見 A-16: Safariのsilent push制約
- Safari/WebKitではsilent Web Pushはサポートされず、pushイベントではユーザー可視通知の表示が求められる。
- v1.7.0では削除イベントPushを完全な無表示処理にせず、元の通知本文を一般的な「Android側で通知が削除されました」に同じtagで置き換える。
- iPad実機のPush購読維持・OS通知置換は未確認。
