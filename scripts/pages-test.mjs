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
    assert.ok(html.includes('github.com/Philosophie-Lab/chief-token-officer'), `${name}: GitHub links use the renamed repo`);
    assert.ok(html.includes('href="https://github.com/Philosophie-Lab/chief-token-officer/releases/latest/download/chief-token-officer.zip"'), name + ' download link');
  }

  // English pages.
  assert.ok(en.includes('<html lang="en">'));
  assert.ok(en.includes('<link rel="canonical" href="https://chief-token-officer.philosophie.ai/en/">'));
  assert.ok(en.includes('<title>Chief Token Officer —'));
  assert.ok(en.includes('href="/zh/" hreflang="zh-CN" lang="zh-CN" title="切换到中文">中文</a>'), 'en page links to /zh/');
  assert.ok(en.includes('href="/fr/" hreflang="fr" lang="fr" title="Passer en français">FR</a>'), 'en page links to /fr/');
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
  assert.ok(zh.includes('<h2>准备好了？完全免费。</h2>'), 'body text translated');
  assert.ok(zh.includes('<span class="hl">CTO。</span>'), 'inline HTML translations kept their tags');
  assert.ok(!zh.includes('Ready? It\'s free.'), 'no English body text left on /zh/');
  assert.ok(en.includes('Your AI team’s <span class="hl">CTO.</span>'));
  assert.ok(en.includes('Track your limits, coordinate AI agents and discover better ways to work with them.'));
  for (const [lang, html, headline, analysis, prompt] of [
    ['en', en, 'Put your AI team to work.', 'Human Contribution', 'Use only'],
    ['zh', zh, '让你的 AI 团队分工协作。', '人的贡献', '仅使用'],
    ['fr', fr, 'Fais travailler tes IA en équipe.', 'Contribution humaine', 'Utilise uniquement'],
  ]) {
    assert.ok(html.includes(headline) && html.includes(analysis) && html.includes(prompt), lang + ' interactive examples');
    for (const id of ['why', 'features', 'dispatch', 'analyze', 'jobs', 'reviews', 'auditDialog', 'install', 'browsers']) {
      assert.equal(html.split('id="' + id + '"').length, 2, lang + ' unique section ' + id);
    }
    assert.equal((html.match(/<details\b/g) || []).length, 9, lang + ' FAQ count');
    assert.doesNotMatch(html, /New in v1[.]5|dispatch-(composer|board)[.]png|github[.]com\/jjliu6\/token-police/);
    for (const shot of ['mini', 'panel', 'break', 'writing', 'ask', 'board', 'second', 'continue', 'analytics', 'books', 'audit', 'insights']) {
      const name = 'shot-' + shot + '-' + lang + '.webp';
      assert.equal(readFileSync(join(out, name)).toString('ascii', 8, 12), 'WEBP', name);
      if (['mini', 'panel', 'break'].includes(shot)) assert.ok(html.includes('src="/' + name + '"'), name);
    }
    const video = 'install-demo-' + (lang === 'fr' ? 'en' : lang) + '.webm';
    assert.ok(html.includes('src="/' + video + '"') && existsSync(join(out, video)), video);
    assert.equal(html.includes('src="/installation-fr.vtt"'), lang === 'fr');
  }
  assert.ok(page('installation-fr.vtt').startsWith('WEBVTT'));

  // French page.
  assert.ok(fr.includes('<html lang="fr">'));
  assert.ok(fr.includes('<link rel="canonical" href="https://chief-token-officer.philosophie.ai/fr/">'));
  assert.ok(fr.includes('<title>Chief Token Officer'));
  assert.ok(fr.includes('<meta name="description" content="Extension Chrome gratuite'), 'fr meta description translated');
  assert.ok(fr.includes('<meta property="og:locale" content="fr_FR">'));
  assert.ok(fr.includes('href="/en/" hreflang="en" lang="en" title="Switch to English">EN</a>'), 'fr page links to /en/');
  assert.ok(fr.includes('href="/zh/" hreflang="zh-CN" lang="zh-CN" title="切换到中文">中文</a>'), 'fr page links to /zh/');
  assert.ok(fr.includes('<h2>Prêt ? C’est gratuit.</h2>') || fr.includes('<h2>Prêt ? C&rsquo;est gratuit.</h2>') || fr.includes("Prêt ? C’est gratuit."), 'fr body text translated');
  assert.ok(fr.includes('<span class="hl">CTO</span> de ton équipe IA.'), 'fr inline HTML translations kept their tags');
  assert.ok(!fr.includes('Ready? It\'s free.'), 'no English body text left on /fr/');
  assert.ok(!fr.includes('Put your AI team to work.') && !zh.includes('Put your AI team to work.'));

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
  assert.ok(en.includes('Manage your AI limits, coordinate a team of agents'), 'en share text');
  assert.ok(zh.includes('觉得有用？发给朋友吧。'), 'zh share prompt');
  assert.ok(zh.includes('复制链接'), 'zh copy label');
  assert.ok(zh.includes('title="分享这个页面"'), 'zh header share title');
  assert.ok(zh.includes('查看 AI 额度、调度多个智能体，复盘自己的协作方法'), 'zh share text');
  assert.ok(!zh.includes('Useful? Send it to a friend.'), 'zh has no English share prompt');
  assert.ok(zh.includes('>复制链接</span>') && !zh.includes('>Copy link</span>'), 'zh copy button is translated');

  assert.ok(fr.includes('Ça t’aide ? Passe-le.') || fr.includes("Ça t’aide"), 'fr share prompt');
  assert.ok(fr.includes('Copier le lien'), 'fr copy label');
  assert.ok(fr.includes('title="Partager cette page"'), 'fr header share title');
  assert.ok(fr.includes('suis tes quotas, coordonne tes agents IA'), 'fr share text');
  assert.ok(!fr.includes('Like it? Spread the word.'), 'fr has no English share prompt');
  assert.ok(fr.includes('>Copier le lien</span>') && !fr.includes('>Copy link</span>'), 'fr copy button is translated');

  console.log('pages-test: OK');
} finally {
  rmSync(out, { recursive: true, force: true });
}

