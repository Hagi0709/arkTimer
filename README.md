# ARK Manager

タイマー・キャラクター管理とサーバー監視のPWAです。Cloudflare版でバックグラウンド監視とプッシュ通知を利用できます。

## サーバー監視

「ツール → サーバー監視」で4桁のASA公式サーバー番号を登録します。登録済みサーバーからの追加、複数登録、並べ替え、削除に対応します。カードを開くと履歴・統計・通知・Discord設定を確認できます。

PCやiPhoneを閉じても、Cloudflareの1分Cronが登録済みのサーバーを監視します。iPhoneでプッシュ通知を受信するにはホーム画面へのアプリ追加と通知許可が必要です。

設定・API・保持期間・制限・デプロイ方法は [サーバー監視の運用手順](docs/server-monitor.md) を参照してください。

## 開発・検証

Node.js 22以降とpnpmを使用します。

```sh
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm run test:runtime
pnpm run deploy:dry
```

`index.html` が配信元です。`app.js` と `style.css` は旧版で、ビルド対象に含めません。ビルドは `public/` を生成します。
