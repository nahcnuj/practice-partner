# practice-partner（練習相手）

練習相手 — a one-tap music practice companion that listens through
the smartphone or tablet microphone and gives encouraging coaching
suggestions. It runs as a Muse web artifact (Space); this
repository holds its source.

ピアノ・軽音楽・歌などの練習を、スマホやタブレットのマイクで聴いて、
点数ではなく「次の一手」を言葉で返す Muse の Space です。演奏の
解析は端末側で行い、演奏の要約だけが声かけ生成のために Muse の
推論へ渡ります。練習記録は導入した人の Muse 環境の中だけに
保存されます。このリポジトリには作者の練習記録・録音・データベースは
含まれていません。新規導入は空の記録から始まります。

## Muse への導入手順（エージェント向け）

利用者が自分の Muse との会話で「このリポジトリから練習相手を
入れて」と頼んだら、Muse は以下の手順で導入すること。人間が
手作業でビルドするものではない。

前提:

- Muse 環境で fullstack の Space（web artifact）が作れること。
- clone のための git とネットワークが使えること。
- 利用者の端末でマイク許可が使えること（練習時に必要。導入と
  デモ確認には不要）。
- GitHub アカウントや認証は不要（公開リポジトリ）。外部
  コネクタや API キーも不要。自動アップデートの確認で、
  このリポジトリの `version.json` を raw URL から読む
  （公開ウェブ読み取り）。
- 楽譜の記号フォント（Noto Music）を Google Fonts から読む。
  読めない環境でも内蔵グリフで描画されるので、導入の必須条件
  ではない。

### 1. 既存の Space がないか確認する

Space 一覧で名前「練習相手」または slug `lian-xi-xiang-shou` が
既にないか確認する。既にある場合は上書き・削除せず、更新として
扱うか利用者に確認する（削除すると練習記録も消える）。更新の
手順は下の「更新」を参照。同名で slug が違う・同 slug で名前が
違う場合も既存として扱い、2つ目を作るかどうかは利用者に確認する。

### 2. リポジトリを取得する

```sh
git clone https://github.com/mahcmuj/practice-partner.git ~/workspace/repos/practice-partner
cd ~/workspace/repos/practice-partner
git rev-parse HEAD   # 導入したコミットを控える
```

既に clone がある場合は、その clone がこのリポジトリのもので
あることを確認し、未コミットの変更（手順 3 の差し替えを含む）が
あれば控えてから `git pull` で最新にする。別リポジトリや素性の
分からない変更がある場合は、別の場所に新規 clone する。
clone 先は作業用であり、Space 本体は手順 4 で作られる。

### 3. 「チャットで話す」の宛先を導入先のものに差し替える（必須）

このアプリには、練習の要約をサイドチャットへ渡す「チャットで
話す」機能がある。配布元のソースでは宛先が作者のサイドチャットに
なっているので、そのまま導入すると要約が届かない。導入前に必ず
差し替えること。

1. 練習の話をする専用サイドチャットを用意する。利用者が既存の
   チャットを指定したら `chat.list` で名前から `chat_id` を引く。
   指定がなければ「ピアノ練習」などの名前で `chat.create`
   （`context_mode: fresh`）で新規作成し、戻り値の `chat_id` を
   控える。導入を再試行する場合は、前に作った専用チャットを
   再利用し、毎回新規作成しない。
2. clone した `server/src/chat-share.ts` の定数
   `SIDE_CHAT_ID` の値を、その `chat_id` に書き換える。
3. 同じファイル内の定数 `TIME_ZONE`（`Asia/Tokyo`）は作者の
   タイムゾーン。利用者のタイムゾーンが違う場合は、利用者の
   ものを IANA 形式（例: `Europe/London`）で書き換える。
   利用者のタイムゾーンが文脈から分からなければ利用者に聞く。
   差し替えるのはこの1か所だけで、「チャットで話す」も
   自動アップデートの依頼もここを参照する。
4. 差し替え後、`grep -n "SIDE_CHAT_ID =" server/src/chat-share.ts`
   と `grep -n "TIME_ZONE =" server/src/chat-share.ts` で、
   新しい `chat_id` と利用者のタイムゾーンになっていることを
   確認する。
5. 書き換えた clone を上流リポジトリへ push しないこと
   （`chat_id` は導入先だけのもの）。

### 4. Space を作成し、ビルダーにソースをそのまま渡す

作成は `artifact.create_web_fullstack` で行う。パラメータは
次のとおり。

- `name`: 「練習相手」
- `icon_subject`: `space.json` の `description` の文面
- `verbatim_request`: 利用者の依頼文そのまま（下の引用ブロックを
  入れない）
- `capabilities`: `public_web_read: true`、`connectors: []`

作成結果で得た実際の slug を控える（`lian-xi-xiang-shou` になる
想定だが、違っても失敗ではない。以後は実際の slug を使う）。
作成を始めたらすぐに、`artifact.send_input` でその slug 宛に
次の趣旨の指示を送ること。ビルドが先に終わって送れなかった
場合は、`artifact.edit`（`verbatim_request` は利用者の依頼文
そのまま）で同じ指示を渡す。要約や再設計をさせず、clone した
ソースをそのまま使うのが要点。ビルダーが clone 先パスを読めない
場合は、必須ファイルを添付・貼付して渡す。

> 練習相手アプリを新規導入する。`~/workspace/repos/practice-partner`
> （コミット `<手順2で控えたSHA>`）のソースをそのまま使って
> ください。再設計・機能の省略・見た目の変更はしないでください。
> - 必須ファイル: `client/`、`server/`、`drizzle/`（全
>   マイグレーションと `drizzle/meta/_journal.json`）、
>   `space.json`、`tsconfig.base.json`、`bunfig.toml`、
>   `DATA-PLAN.md`、`package.json`、`version.json`、
>   `AGENTS.md`（下記の節の扱いを除く）
> - `space.json` の `platformVersion` や slug は、導入先の現行
>   形式・実際の slug に合わせてよい。名前と説明はそのまま。
> - `server/src/chat-share.ts` の `SIDE_CHAT_ID` は
>   `<手順3のchat_id>`、タイムゾーンは `<利用者のタイムゾーン>`
>   になっていることを確認してください（配布元の値のままに
>   しない）。
> - `package.json` には Muse 環境の `@hatch/space-sdk`
>   （`file:/opt/hatch/skills/spaces/ts-runtime/dist/space-sdk.tgz`）
>   を依存に加えてください。リポジトリの `package.json` /
>   `bun.lock` には意図的に入っていません（下記 CI の節参照）。
>   その他の依存バージョンは変えないでください。`bun.lock` は
>   導入先で再生成して構いません。
> - `tests/`、`.github/`、`README.md`、`LICENSE` は Space には
>   不要です（clone 側に残してください）。
> - `AGENTS.md` の「GitHub push policy」の節は配布元の運用
>   ルールなので、導入先の Space には持ち込まないでください。
>   楽譜コンポーネントのレビュー規則の節は残して構いません。
> - データベースは空から始め、マイグレーションを全て適用して
>   ください。作者の練習記録は存在しません。
> - 外部コネクタは不要です。公開ウェブ読み取りは、楽譜フォント
>   （Google Fonts）の取得と、自動アップデート確認
>   （このリポジトリの `version.json`）に使います。

ビルダーが質問してきたら、上記の範囲で答える。利用者の判断が
要る質問（既存データの扱いなど）は利用者に聞く。ビルド完了の
報告だけで終わらせず、手順 5 で確認する。

### 5. 導入できたか確認する

1. Space 一覧に「練習相手」（slug `lian-xi-xiang-shou`）があり、
   開けること。
2. 公開アクションに少なくとも `finishsession`、`listsessions`、
   `sharesessiontochat`、`confirmchatshare`、`saverecording`、
   `listrecordings` があること。
3. `listsessions` を実行し、`sessions` が空配列で
   `totalSessions` が 0 であること（新規導入）。
4. Space の初期画面が表示されること（`artifact.inspect` 等）。
   「デモの音で試す」の結果画面（声かけと楽譜）は、エージェントが
   押せない場合は利用者に押してもらい、出たか確認する。デモは
   記録に残らない。
5. 利用者に伝えること:
   - 練習を始めるとマイク許可を求められる。
   - 録音は常に行われ、練習の音声が自分の
     Muse 環境に保存される（録音中は画面に表示され、記録
     タブで再生・ダウンロード・削除できる）。オン/オフの
     切り替えはない。
   - 「チャットで話す」は、手順 3 で用意したサイドチャットに
     要約が届く。最初の実練習の記録ができたら一度試して、
     届くことを確認する。
   - 自動アップデートは初期状態でオンで、新しいバージョンが
     出たらサイドチャットへ更新を頼んで記録を保ったまま
     新しくする。止めたい場合は記録タブ下部の
     「自動アップデート：する」を押してオフにする。
6. 導入記録として、実際の slug・導入したコミット SHA・
   `chat_id`・タイムゾーンを、clone 内の未追跡ファイル
   `INSTALL.local.md`（または自分のメモリ）に保存する。更新時に
   必要になる。`INSTALL.local.md` は push しない。
7. アップデート確認の定期実行を登録する。Space は開いた
   ときと、開いたまま朝9時ごろにも自分で確認するが、閉じて
   いる間も新しいバージョンに気づけるよう、
   `checkforupdate` アクション（`force: true`）を1日1回、
   利用者のタイムゾーンの朝（例: 9:00）に実行する
   スケジュールを、この Space 所有で作る。既に同じ定期実行が
   あれば重複させない。

### 更新

#### 自動アップデートの仕組みがない版からの更新

v1.1.0 より前の版には自動アップデートの仕組みがなく、
バージョン表示もない（記録タブ下部に「アップデート」の欄が
なければ旧版）。その版を使っている人は、自分の Muse との
会話で次のように頼めば最新版へ更新できる。

> 練習相手を最新版に更新して。
> https://github.com/mahcmuj/practice-partner の README の
> 「自動アップデートの仕組みがない版からの更新」に従って、
> 練習記録を消さずに更新して。

頼まれた Muse は以下の手順で更新すること。新規導入
（手順 1〜5）ではない。既存の Space を消して作り直すと
練習記録・録音も消えるので、絶対にしないこと。

1. Space 一覧で既存の「練習相手」を確認し、実際の slug を
   控える。見つからなければ新規導入（手順 1〜5）に切り替える。
2. 更新前の状態を控える: `listsessions` の `totalSessions`、
   現在の `SIDE_CHAT_ID` とタイムゾーン（clone 内の
   `INSTALL.local.md` があればそれ、なければ既存 Space の
   `server/src/chat-share.ts` から読む。読めなければ、
   「チャットで話す」の届くサイドチャットを利用者に聞いて
   手順 3 の方法で引き直す）。
3. リポジトリを取得する（手順 2）。既存 clone がある場合は
   `git checkout -- server/src/chat-share.ts` で手順 3 の
   編集を戻してから `git pull` し、控えた `SIDE_CHAT_ID` と
   タイムゾーンの差し替えを再適用する。配布元の
   `SIDE_CHAT_ID` のままにしない（要約が作者のチャット宛に
   なって届かなくなる）。
4. 既存 Space への編集は `artifact.edit`
   （`verbatim_request` は利用者の更新依頼そのまま）で始め、
   直後に `artifact.send_input` で手順 4 と同じ趣旨の指示を
   送る。必須ファイルには `version.json` も含める。
   データベースは消さず、マイグレーションは追加分だけ
   適用させる。Space 側にリポジトリへ未反映の変更がある
   場合は、それを上書きせず、更新を止めて利用者に知らせる。
5. アップデート確認の定期実行を登録する（手順 5-7）。
   旧版にはないので、この更新で初めて付ける。
6. 確認する: Space が開けること、記録タブ下部に
   「アップデート」の欄がありバージョンが最新
   （`version.json` の `version`）になっていること、
   `totalSessions` が更新前より減っていないこと、公開
   アクションに `checkforupdate` があること。導入記録
   （手順 5-6）の SHA を更新する。
7. 利用者に伝えること: 自動アップデートは初期状態でオンで、
   次からは新しいバージョンが出たら自動で更新を頼む。
   止めたい場合は記録タブ下部でオフにできる。

#### 自動アップデートの仕組み

Space は自分のソースを書き換えられないので、更新は
「気づく → サイドチャットへ頼む → そちらの Muse が取り込む」
の3段で進む。

- 現在のバージョンは画面下の「記録」タブに常に小さく表示され、
  記録タブ下部の「アップデート」欄でも確認できる。最新版の
  告知はリポジトリ直下の `version.json`
  （`version` と1行の `notes`）。Space は開いたときに必ず、
  開いたままなら朝9時ごろとタブが戻ったときにも
  `version.json` を raw URL から読み、閉じている間の
  1日1回の定期実行（手順 5-7）も併用する。新しければ
  練習画面下部のバナーで知らせる。確認が失敗しても
  バージョン表示と、前に知った更新の案内は消えない。
- 自動アップデートがオン（初期状態）なら、気づいた時点で
  サイドチャットへ更新を依頼する。オフなら、サイドチャットへ
  1回だけ知らせ、更新は Space の「アップデートする」ボタン
  かチャットでの依頼で始まる。同じバージョンへの依頼は
  重複しない。依頼の受け渡しは「チャットで話す」と同じ経路で、
  届いたかどうかが Space 側に記録される。
- 実際に取り込むのはサイドチャットの Muse で、下の
  「取り込み手順」に従う。練習記録は保たれる。

配布側の約束: 導入済み Space に届けたい変更を push するときは、
`server/src/version.ts` の `APP_VERSION` と `version.json` を
同じ新しいバージョンに上げ、`notes` に変更内容を1行書く。
2つがずれているとテストが落ちる。バージョンを上げない push は
導入済み Space には届かない（次のバージョン上げでまとめて届く）。

#### 取り込み手順

新しいコミットを取り込むときは、まず現在の `SIDE_CHAT_ID` と
タイムゾーンを控え（`INSTALL.local.md` があればそれを使う）、
`git checkout -- server/src/chat-share.ts` で手順 3 の編集を
戻してから `git pull` し、差し替えを再適用する。更新前に
`listsessions` の `totalSessions` を控える。Space 側に
リポジトリへ未反映の変更がある場合は、それを上書きしない。
差分を確認し、未反映の変更を消しそうなら更新を止めて
利用者に知らせる。既存 Space への編集は `artifact.edit`
（`verbatim_request` は利用者の更新依頼そのまま。自動
アップデートの場合はその依頼文）で始め、直後に
`artifact.send_input` で手順 4 と同じ趣旨の指示を送る。
練習記録のデータベースは消さず、マイグレーションは
追加分だけ適用させる。更新後、手順 5 の 1・2・4 と、
`totalSessions` が更新前より減っていないこと、記録タブの
バージョン表示が新しいバージョンになっていることを確認し、
導入記録の SHA を更新する。定期実行（手順 5-7）がなければ
この機会に登録する。

### 削除

Space を削除すると練習記録・録音も含めて元に戻せない。削除は
利用者が明示的に頼んだときだけ行い、事前にその旨を伝える。

## 静的版（GitHub Pages、Museなしで動く版）

Space 版と同じクライアントを、サーバーなしでブラウザだけで
動かす版。nahcnuj アカウントの fork の `main` をこの静的版にし、
GitHub Pages のプロジェクトサイトとして
`www.nahcnuj.work/practice-partner/` で公開する想定
（開発の主は mahcmuj 側。静的版の変更は mahcmuj の
`static-pages` ブランチで進め、fork へ PR する）。


Space 版との違い:

- 練習記録と教えてもらった拍子は、このブラウザの
  localStorage に保存される。サーバーへは何も送られない。
  ブラウザのデータを消すと記録も消える。別の端末・ブラウザ
  とは共有されない。
- 録音は常に録音される（オン/オフの切り替えは
  ない。録音中は画面に表示され、記録タブで再生・
  ダウンロード・削除できる）。保存先は IndexedDB。容量はブラウザの
  割り当て次第で、上限に達すると保存に失敗し、その旨が
  画面に出る（録音なしで練習自体は続けられる）。
- 声かけはモデル生成ではなく、Space 版のフォールバックと
  同じ規則ベースの読み（曲名→練習の形→前回との比較→
  次の一手）。小節数や弾き直しの読みは Space 版と同じ
  コードを使う。
- 「チャットで話す」と自動アップデートは Muse 前提の
  機能なので静的版では表示されない。更新はページの
  再読み込みで済む。
- PWA 対応。ホーム画面に追加してアプリとして開ける。
  アプリシェル（HTML・JS・CSS・アイコン）は Service Worker
  がキャッシュするので、オフラインでも開ける。広告は
  キャッシュされず、オフラインでは表示されない。
- 解析は端末側、マイク音声が外部へ出ることはない
  （録音もブラウザ内だけ）。楽譜フォント
  （Noto Music）だけ Google Fonts から読む。読めない環境
  では内蔵グリフで描画される。

ビルドと確認:

```sh
bun ci
bun run build:static   # static/dist/ に相対パスだけで生成
bun test tests/        # 静的版コアのテストを含む
```

`static/dist/` を任意の静的ホスティングに置けば動く。
アセットはすべて相対パスなので、ドメイン直下でも
`/practice-partner/` のようなサブパス配下でもそのまま動く。

GitHub Pages への公開手順（fork 側で一度だけ）:

1. nahcnuj アカウントでこのリポジトリを fork する。
2. fork の Settings → Pages → Build and deployment の
   Source を「GitHub Actions」にする。カスタムドメインは
   ユーザーサイト（nahcnuj.github.io）側の
   `www.nahcnuj.work` を引き継ぐので、fork 側では設定しない。
3. 静的版の PR を fork の `main` にマージする。
   `.github/workflows/pages.yml` がビルドして Pages へ
   デプロイする（ワークフローは
   `nahcnuj/practice-partner` でのみ動くようガードしてある。
   公開リポジトリを変える場合はガードも書き換える）。
4. 以後の更新は、mahcmuj 側 `static-pages` ブランチの
   変更を fork へ PR → マージで公開される。fork の
   「Sync fork」で mahcmuj の `main`（Space 版）を取り込むと
   静的版が上書きされるので、同期はしないこと。

広告について: 生成された楽譜（振り返り画面）のすぐ下と、
記録タブを開いたとき（「とじる」と右上の×で閉じられる）に
広告枠があり、ビルド時の環境変数 `SCORE_AD_HTML` のHTMLが
そのまま注入される（中の `<script>` も実行される）。
未設定なら枠自体が出ない。GitHub Pages公開では、fork側
リポジトリの Settings → Environments → github-pages の
Variables に `SCORE_AD_HTML` を設定すると、pagesワークフロー
がビルド時に渡す。Space版には広告は出ない。

## Dependencies and CI

The app imports `@hatch/space-sdk`, which is only available inside
Muse (a local `file:` tarball there), so it is deliberately not
listed in this repository's `package.json` / `bun.lock`: with it,
`bun ci` cannot run anywhere else, including CI. Everything else
is locked in `bun.lock` and CI installs it with `bun ci` before
running `bun test tests/`. The tests import only modules that do
not depend on `@hatch/space-sdk` (pure client/server helpers), so
they can run outside the Muse environment. Building or
typechecking the full app requires the Muse environment, where the
SDK is present. The static build (`bun run build:static`) is the
exception: it aliases the SDK pieces to the shims in `static/` and
the API layer to `client/src/static-api.ts`, so it builds anywhere
`bun ci` works, with no new dependencies.

## License

Apache License 2.0（`LICENSE` 参照）。
