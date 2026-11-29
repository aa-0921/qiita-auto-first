/**
 * 技術 × キーワード or マインド・キャリア系トピックをランダムに選び、
 * OpenRouter で記事を生成して Qiita に投稿するスクリプト
 *
 * テーマ（技術・キーワード・マインド系トピック・プロンプト）は config/articleTheme.js で定義。
 * 必要環境変数: QIITA_ACCESS_TOKEN, OPENROUTER_API_KEY
 *
 * 実行例:
 *   node scripts/autoCreateArticleFromTheme.js
 *   node scripts/autoCreateArticleFromTheme.js --bg
 */

import {
  runWithCore,
  QiitaAPIClient,
  createArticleFromTechKeyword,
  createArticleFromMotivationTopic,
} from '@aa-0921/qiita-auto-core';
import {
  TECHNOLOGIES,
  KEYWORDS,
  SYSTEM_PROMPT,
  PROMPT_TEMPLATE,
  MOTIVATION_TOPICS,
  MOTIVATION_PROMPT_TEMPLATE,
  LISTICLE_TOPICS,
  LISTICLE_SYSTEM_PROMPT,
  LISTICLE_PROMPT_TEMPLATE,
} from '../config/articleTheme.js';

/**
 * 記事タイプの出現比率
 * 「〇〇10選」系（リスト記事）が最も伸びた実績があるため主力にし、残りを他タイプに割り振る
 */
const LISTICLE_RATE = 0.7;   // 〇〇10選（リスト記事）
const MOTIVATION_RATE = 0.15; // マインド・キャリア系（残り 0.15 が技術 × キーワード）

const ARTICLE_TYPE_LABELS = {
  listicle: '〇〇10選（リスト記事）',
  motivation: 'マインド・キャリア系（駆け出しエンジニア向けトピック）',
  techKeyword: '技術 × キーワード',
};

/**
 * 記事タイプを決める
 *
 * 通常は上の比率に従ってランダムに選ぶが、環境変数 ARTICLE_TYPE でタイプを固定できる
 * （GitHub Actions の手動実行で、狙ったタイプの記事を動作確認するため）
 */
function pickArticleType() {
  const forced = process.env.ARTICLE_TYPE?.trim();
  if (forced && forced !== 'random') {
    if (!ARTICLE_TYPE_LABELS[forced]) {
      throw new Error(
        `ARTICLE_TYPE の値が不正です: ${forced}（指定できるのは random / ${Object.keys(ARTICLE_TYPE_LABELS).join(' / ')}）`
      );
    }
    console.log('ARTICLE_TYPE の指定によりタイプを固定します');
    return forced;
  }

  const rand = Math.random();
  if (rand < LISTICLE_RATE) return 'listicle';
  if (rand < LISTICLE_RATE + MOTIVATION_RATE) return 'motivation';
  return 'techKeyword';
}

// 本文の最初の見出しの最初の段落の直後に挿入するプロモーション文（見出しが無い場合は末尾に付与）
const ARTICLE_PROMOTION_BLOCK = `

✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨

https://www.youtube.com/@tech-trend-zunda-metan/featured

最新ツール・トレンド情報をずんだもん×めたんが解説するYouTubeチャンネルを運営しています！
いいね、チャンネル登録してもらえると嬉しいです🙇‍♂️

---

ハジメル.dev: https://hajimeru-dev.vercel.app/

「ひとりで続けるのは難しい」「何から学べばいいか分からない」という方向けに、
プログラミングのマンツーマンレッスンサービス「ハジメル.dev」も運営しています。
未経験OK・オンライン完結・月額制/違約金なしなので、気軽に無料相談してみてください🙇‍♂️

✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨✨
`.trim();

/**
 * 最初の見出しの、最初の段落（またはコードブロック・リストなどのひとかたまり）の直後に紹介ブロックを挿入する
 *
 * 紹介ブロックを読者の目に早く触れさせるため、1 つ目の見出しのすぐ下の 1 段落を読んだ位置に置く。
 * コードブロック内の「# コメント」を見出しと誤認しないよう、``` / ~~~ の内外を追う。
 * 見出しが無い記事は末尾に付ける。
 */
function insertFooterAfterFirstParagraph(body, footer) {
  const lines = body.split('\n');
  const isFence = (l) => /^\s*(```|~~~)/.test(l);
  const isHeading = (l) => /^\s*#{1,6}\s+/.test(l);
  let inFence = false;
  let first = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (isFence(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && isHeading(lines[i])) {
      first = i;
      break;
    }
  }
  if (first === -1) {
    return body.trimEnd() + '\n\n' + footer;
  }

  // 見出しの次の空行を飛ばし、最初のかたまり（空行まで）の終わりを探す
  let i = first + 1;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i < lines.length && !isHeading(lines[i])) {
    inFence = false;
    for (; i < lines.length; i += 1) {
      if (isFence(lines[i])) {
        inFence = !inFence;
        continue;
      }
      if (!inFence && (lines[i].trim() === '' || isHeading(lines[i]))) break;
    }
  }

  const before = lines.slice(0, i).join('\n').trimEnd();
  const after = lines.slice(i).join('\n').trimStart();
  return after ? `${before}\n\n${footer}\n\n${after}` : `${before}\n\n${footer}`;
}

/**
 * リスト記事の項目数が指定個数に足りているか確認し、不足していれば警告ログを出す
 *
 * core の品質チェックは ## が 3 個以上あれば合格するため、「10 選」というタイトルなのに
 * 項目が数個しかない記事もそのまま投稿されうる。投稿は止めず、実態をログで追えるようにする。
 */
function warnIfListicleItemsMissing(title, body) {
  // 「10 選」「7選」などから期待個数を取る
  const expected = Number(title.match(/(\d+)\s*選/)?.[1] ?? 0);
  if (!expected) {
    console.log('[WARN] 項目数チェック: タイトルから個数を判定できません（「〇〇10選」形式になっていない可能性）');
    return;
  }

  // ### 以下の小見出しは数えない。「まとめ」などの締めの見出しは項目に含めない
  const headings = body.match(/^##[^#].*$/gm) || [];
  const itemCount = headings.filter((h) => !/まとめ|おわりに|終わりに|最後に/.test(h)).length;

  if (itemCount < expected) {
    console.log(`[WARN] 項目数チェック: 不足（期待 ${expected} 個 / 実際 ${itemCount} 個）`);
  } else {
    console.log(`[OK] 項目数チェック: 期待 ${expected} 個 / 実際 ${itemCount} 個`);
  }
}

await runWithCore(async () => {
  let apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY を設定してください（.env または環境変数）');
  }
  // 前後の空白・改行を除去してから渡す（.env のコピペミスで 401 になることがある）
  process.env.OPENROUTER_API_KEY = apiKey;
  const keyPreview = apiKey.length >= 4 ? `${apiKey.slice(0, 4)}...${apiKey.slice(-2)}` : '(短すぎ)';
  console.log('[DEBUG] OPENROUTER_API_KEY: 設定済み 長さ=' + apiKey.length + ' プレビュー=' + keyPreview);

  const token = process.env.QIITA_ACCESS_TOKEN;
  if (!token) {
    throw new Error('QIITA_ACCESS_TOKEN を設定してください（.env または環境変数）');
  }

  // 70%「〇〇10選」系、15%「マインド・キャリア系」、15%「技術 × キーワード」で記事タイプを決める
  const articleType = pickArticleType();
  console.log('');
  console.log('--- 記事タイプ選択 ---');
  console.log('選択されたタイプ:', ARTICLE_TYPE_LABELS[articleType]);

  // リスト記事もトピック 1 つから生成するため、core の createArticleFromMotivationTopic（{{topic}} 置換）を流用する
  let article;
  if (articleType === 'listicle') {
    article = await createArticleFromMotivationTopic({
      topics: LISTICLE_TOPICS,
      systemPrompt: LISTICLE_SYSTEM_PROMPT,
      promptTemplate: LISTICLE_PROMPT_TEMPLATE,
    });
  } else if (articleType === 'motivation') {
    article = await createArticleFromMotivationTopic({
      topics: MOTIVATION_TOPICS,
      systemPrompt: SYSTEM_PROMPT,
      promptTemplate: MOTIVATION_PROMPT_TEMPLATE,
    });
  } else {
    article = await createArticleFromTechKeyword({
      technologies: TECHNOLOGIES,
      keywords: KEYWORDS,
      systemPrompt: SYSTEM_PROMPT,
      promptTemplate: PROMPT_TEMPLATE,
    });
  }

  // リスト記事は「10 選」と書いてあるのに項目が足りないことがあるため、投稿前に確認する
  if (articleType === 'listicle') {
    warnIfListicleItemsMissing(article.title, article.body);
  }

  // 本文の最初の見出しの最初の段落の直後にプロモーション文を追加（見出しが無い場合は末尾）
  article.body = insertFooterAfterFirstParagraph(article.body, ARTICLE_PROMOTION_BLOCK);

  // --- 生成記事の内容をログ出力（確認・改善用） ---
  console.log('');
  console.log('========== 生成された記事（投稿内容） ==========');
  console.log('');
  console.log('【タイトル】');
  console.log(article.title);
  console.log('');
  console.log('【タグ】');
  console.log(article.tags.map((t) => t.name).join(', '));
  console.log('');
  console.log('【本文】');
  console.log('---');
  console.log(article.body);
  console.log('---');
  console.log('');
  console.log('========== 以上 ==========');

  const client = new QiitaAPIClient(token);
  const item = await client.createItem({
    ...article,
    private: false,
  });
  console.log('');
  console.log('投稿しました:', item.url);
  console.log('ID:', item.id);
});
