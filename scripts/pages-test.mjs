// Renders the landing page into a temp dir and checks the result is complete:
// every language page exists, nothing is left untranslated or unfilled, the
// SEO tags point at the right URLs, and no asset path is relative (the pages
// live one folder deep, so "icon.png" would 404 while "/icon.png" works).

import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from './build-pages.mjs';

const out = mkdtempSync(join(tmpdir(), 'pages-'));
try {
  await build(out);
  for (const lang of ['en', 'zh', 'fr']) {
    const redirect = readFileSync(join(out, 'en', lang, 'index.html'), 'utf8');
    assert.ok(redirect.includes(`location.replace('/${lang}/' + location.search + location.hash)`));
  }
  const page = (rel) => readFileSync(join(out, rel), 'utf8');
  const root = page('index.html');
  const en = page('en/index.html');
  const fr = page('fr/index.html');
  const zh = page('zh/index.html');

  const site = 'https://chief-token-officer.philosophie.ai';
  assert.ok(page('robots.txt').includes(`Sitemap: ${site}/sitemap.xml`));
  const sitemap = page('sitemap.xml');
  for (const lang of ['en', 'fr', 'zh']) {
    assert.ok(sitemap.includes(`<loc>${site}/${lang}/</loc>`));
  }
  for (const [, href] of sitemap.matchAll(/href="([^"]+)"/g)) {
    assert.equal(new URL(href).origin, site);
  }

  for (const [lang, html] of [['en', root], ['en', en], ['zh', zh], ['fr', fr]]) {
    for (const kind of ['panel', 'break']) {
      const file = `shot-${kind}-${lang}.png`;
      const png = readFileSync(join(out, file));
      const size = `width="${png.readUInt32BE(16)}" height="${png.readUInt32BE(20)}"`;
      assert.equal(html.split(`src="/${file}" ${size}`).length - 1, kind === 'panel' ? 2 : 1, file);
    }
  }

  // Assets copied, build inputs left out.
  assert.ok(existsSync(join(out, 'icon-128.png')), 'assets are copied to the site root');
  assert.ok(existsSync(join(out, 'og-image.png')), 'social card image is copied to the site root');
  const og = readFileSync(join(out, 'og-image.png'));
  assert.equal(og.readUInt32BE(16), 1200, 'og-image.png is 1200px wide (X/Facebook minimum for a large card)');
  assert.equal(og.readUInt32BE(20), 630, 'og-image.png is 630px tall');
  assert.ok(og.length < 5 * 1024 * 1024, 'og-image.png is under X\'s 5 MB cap');
  assert.ok(!existsSync(join(out, 'i18n')), 'translation source is not deployed');

  for (const [name, html] of [['/', root], ['/en/', en], ['/fr/', fr], ['/zh/', zh]]) {
    assert.ok(!/\{\{\w+\}\}/.test(html), `${name}: every {{placeholder}} filled`);
    assert.ok(!html.includes('build:root-redirect'), `${name}: build marker removed`);
    assert.ok(!html.includes('TEMPLATE'), `${name}: template banner removed`);
    assert.ok(!/\sdata-i18n/.test(html), `${name}: data-i18n attributes stripped`);
    assert.ok(!/<html[^>]*>[\s\S]*?\bsrc="[^/h]/.test(html), `${name}: no relative src= paths`);
    assert.ok(!/href="[a-z0-9-]+\.(png|json|webm)"/.test(html), `${name}: no relative href= paths`);
    assert.ok(html.includes('hreflang="en" href="https://chief-token-officer.philosophie.ai/en/"'), `${name}: hreflang en`);
    assert.ok(html.includes('hreflang="fr" href="https://chief-token-officer.philosophie.ai/fr/"'), `${name}: hreflang fr`);
    assert.ok(html.includes('hreflang="zh-CN" href="https://chief-token-officer.philosophie.ai/zh/"'), `${name}: hreflang zh`);
    assert.ok(html.includes(`hreflang="x-default" href="${site}/en/"`), `${name}: hreflang x-default`);
    assert.ok(html.includes("fetch('/version.json'"), `${name}: version.json fetched from site root`);
    assert.ok(html.includes('property="og:image" content="https://chief-token-officer.philosophie.ai/og-image.png"'), `${name}: og:image is the 1200x630 card, not the 128px icon`);
    assert.ok(html.includes('name="twitter:card" content="summary_large_image"'), `${name}: twitter:card so X renders a large preview`);
    assert.ok(html.includes('name="twitter:image" content="https://chief-token-officer.philosophie.ai/og-image.png"'), `${name}: twitter:image matches og:image`);
    assert.ok(!html.includes('Coding Agents Usage'), `${name}: old brand name is gone`);
    assert.ok(!html.includes('coding-agent-usage-tracking'), `${name}: old GitHub repo path is gone`);
    assert.ok(html.includes('github.com/jjliu6/token-police'), `${name}: GitHub links use the renamed repo`);
  }

  // English pages.
  assert.ok(en.includes('<html lang="en">'));
  assert.ok(en.includes('<link rel="canonical" href="https://chief-token-officer.philosophie.ai/en/">'));
  assert.ok(en.includes('<title>Chief Token Officer —'));
  assert.ok(en.includes('href="/zh/" hreflang="zh-CN" lang="zh-CN" title="切换到中文">中文</a>'), 'en page links to /zh/');
  assert.ok(en.includes('href="/fr/" hreflang="fr" lang="fr" title="Passer en français">FR</a>'), 'en page links to /fr/');
  assert.ok(en.includes('src="/shot-panel-en.png"') && !en.includes('install-demo-'), 'en assets');
  assert.ok(!en.includes('location.replace'), '/en/ has no redirect script');

  // Root = English + redirect script.
  assert.ok(root.includes("location.replace('/zh/'"), 'root redirects Chinese readers');
  assert.ok(root.includes("location.replace('/fr/'"), 'root redirects French readers');
  assert.ok(root.includes("history.replaceState(null, '', '/en/'"), 'root rewrites the URL to /en/');
  assert.equal(root.replace(/<script>\n\/\* Root URL only[\s\S]*?<\/script>\n/, ''), en, 'root is otherwise identical to /en/');
  assert.ok(root.indexOf('location.replace') < root.indexOf('<style>'), 'redirect runs before the stylesheet');

  // Chinese page.
  assert.ok(zh.includes('<html lang="zh-CN">'));
  assert.ok(zh.includes('<link rel="canonical" href="https://chief-token-officer.philosophie.ai/zh/">'));
  assert.ok(zh.includes('<title>Chief Token Officer'));
  assert.ok(zh.includes('<meta name="description" content="免费开源的 Chrome 扩展'), 'meta description translated');
  assert.ok(zh.includes('<meta property="og:locale" content="zh_CN">'));
  assert.ok(zh.includes('href="/en/" hreflang="en" lang="en" title="Switch to English">EN</a>'), 'zh page links to /en/');
  assert.ok(zh.includes('href="/fr/" hreflang="fr" lang="fr" title="Passer en français">FR</a>'), 'zh page links to /fr/');
  assert.ok(zh.includes('src="/shot-panel-zh.png"') && !zh.includes('install-demo-'), 'zh assets');
  assert.ok(zh.includes('<h2>准备好了？完全免费。</h2>'), 'body text translated');
  assert.ok(zh.includes('<span class="hl">CTO。</span>'), 'inline HTML translations kept their tags');
  assert.ok(!zh.includes('Ready? It\'s free.'), 'no English body text left on /zh/');
  assert.ok(en.includes('New in v1.5'), 'en dispatch section');
  assert.ok(en.includes('Filled in, not sent.'), 'en dispatch prefill promise');
  for (const page of [en, zh]) assert.doesNotMatch(page, /dispatch-(composer|board)[.]png|demo-video/);
  assert.ok(zh.includes('v1.5 新增'), 'zh dispatch eyebrow');
  assert.ok(zh.includes('只填进去，不替你发出去'), 'zh dispatch prefill promise');
  assert.ok(zh.includes('「指派」会替我发出去吗？'), 'zh dispatch FAQ');
  assert.ok(!zh.includes('New in v1.5'), 'zh has no English dispatch eyebrow');
  assert.ok(!zh.includes('One prompt, opened in'), 'zh has no English dispatch headline');

  // French page.
  assert.ok(fr.includes('<html lang="fr">'));
  assert.ok(fr.includes('<link rel="canonical" href="https://chief-token-officer.philosophie.ai/fr/">'));
  assert.ok(fr.includes('<title>Chief Token Officer'));
  assert.ok(fr.includes('<meta name="description" content="Extension Chrome gratuite'), 'fr meta description translated');
  assert.ok(fr.includes('<meta property="og:locale" content="fr_FR">'));
  assert.ok(fr.includes('href="/en/" hreflang="en" lang="en" title="Switch to English">EN</a>'), 'fr page links to /en/');
  assert.ok(fr.includes('href="/zh/" hreflang="zh-CN" lang="zh-CN" title="切换到中文">中文</a>'), 'fr page links to /zh/');
  assert.ok(fr.includes('src="/shot-panel-fr.png"') && !fr.includes('install-demo-'), 'fr uses French screenshots');
  assert.ok(fr.includes('<h2>Prêt ? C’est gratuit.</h2>') || fr.includes('<h2>Prêt ? C&rsquo;est gratuit.</h2>') || fr.includes("Prêt ? C’est gratuit."), 'fr body text translated');
  assert.ok(fr.includes('<span class="hl">CTO</span> de ton équipe IA.'), 'fr inline HTML translations kept their tags');
  assert.ok(!fr.includes('Ready? It\'s free.'), 'no English body text left on /fr/');
  assert.ok(fr.includes('Nouveau en v1.5'), 'fr dispatch eyebrow');
  assert.ok(fr.includes('Collé, pas envoyé'), 'fr dispatch prefill promise');
  assert.ok(fr.includes('Dispatch envoie le prompt à ma place'), 'fr dispatch FAQ');
  assert.ok(!fr.includes('New in v1.5'), 'fr has no English dispatch eyebrow');
  assert.ok(!fr.includes('One prompt, opened in'), 'fr has no English dispatch headline');

  // English body text is untouched on /en/ (spot checks: first and last translatable strings).
  assert.ok(en.includes('<span>Chief Token Officer</span>'), 'first English string kept');
  assert.ok(en.includes("<p>Unofficial. Not affiliated with Anthropic, OpenAI, xAI, Cursor or Google."), 'last English string kept');

  // Social share: header shortcut + bottom buttons, both languages.
  for (const [name, html] of [['/en/', en], ['/fr/', fr], ['/zh/', zh], ['/', root]]) {
    assert.ok(html.includes('id="share"'), `${name}: share block`);
    assert.ok(html.includes('id="header-share"'), `${name}: header share button`);
    assert.ok(html.includes('data-network="x"'), `${name}: X`);
    assert.ok(html.includes('data-network="linkedin"') && html.includes('data-network="reddit"'), `${name}: LinkedIn and Reddit`);
    assert.ok(html.includes('id="share-copy"'), `${name}: copy-link button`);
    assert.ok(!html.includes('data-network="weibo"') && !html.includes('service.weibo.com'), `${name}: no Weibo integration`);
    assert.ok(!html.includes('id="share-native"') && !html.includes('navigator.share'), `${name}: no unrestricted native share sheet`);
    assert.ok(html.includes('function shareHref('), `${name}: share URLs are filled in the page script`);
    assert.ok(html.includes('via=jjl13579'), `${name}: X intent credits the author`);
  }
  assert.ok(en.includes('Useful? Send it to a friend.'), 'en share prompt');
  assert.ok(en.includes('Copy link'), 'en copy label');
  assert.ok(en.includes('title="Share this page"'), 'en header share title');
  assert.ok(en.includes('remaining AI coding quota'), 'en share text');
  assert.ok(zh.includes('觉得有用？发给朋友吧。'), 'zh share prompt');
  assert.ok(zh.includes('复制链接'), 'zh copy label');
  assert.ok(zh.includes('title="分享这个页面"'), 'zh header share title');
  assert.ok(zh.includes('一眼看清 Claude Code、Codex、Cursor、Grok、Gemini 还剩多少额度'), 'zh share text');
  assert.ok(!zh.includes('Useful? Send it to a friend.'), 'zh has no English share prompt');
  assert.ok(zh.includes('>复制链接</span>') && !zh.includes('>Copy link</span>'), 'zh copy button is translated');

  assert.ok(fr.includes('Ça t’aide ? Passe-le.') || fr.includes("Ça t’aide"), 'fr share prompt');
  assert.ok(fr.includes('Copier le lien'), 'fr copy label');
  assert.ok(fr.includes('title="Partager cette page"'), 'fr header share title');
  assert.ok(fr.includes('quota restant de Claude Code'), 'fr share text');
  assert.ok(!fr.includes('Like it? Spread the word.'), 'fr has no English share prompt');
  assert.ok(fr.includes('>Copier le lien</span>') && !fr.includes('>Copy link</span>'), 'fr copy button is translated');

  console.log('pages-test: OK');
} finally {
  rmSync(out, { recursive: true, force: true });
}
