import { filingCard,publicFilingShareTitle } from '../server/services/publicCards.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs';
import ts from 'typescript';

const source=ts.createSourceFile('server.ts',fs.readFileSync('server.ts','utf8'),ts.ScriptTarget.Latest,true);
const wanted=new Set(['escapeHtmlText','escapeHtmlAttr','renderAnnouncementPage']);
const functions=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&wanted.has(n.name?.text)).map(n=>n.getText(source));
assert.equal(functions.length,wanted.size);
const context=vm.createContext({filingCard,publicFilingShareTitle,
  publicFilingPresentation:()=>({iso:'2026-12-03T13:07:24Z',date:'03 Dec 2026, 06:37:24 PM IST',category:'Other'}),
  getRecentAnnouncements:async()=>[],
  AI_STUDIO_REDIRECT_SCRIPT:'',
  scriptSafeJson:s=>s,
});
vm.runInContext(ts.transpileModule(functions.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);

test('verified filing subject duplicated issuer and code become one clear card title',()=>{
  assert.equal(context.publicFilingShareTitle('Dhruv Consultancy Services Ltd','Dhruv Consultancy Services Ltd - 541302 - Regulation 30 Project Updates',541302),'Regulation 30 Project Updates — Dhruv Consultancy Services Ltd');
});
test('escape regex punctuation and do not strip a different security code',()=>{
  assert.equal(context.publicFilingShareTitle('A+B (India) Ltd','a+b (india) ltd – 500102 – Audited results','500101'),'500102 – Audited results — A+B (India) Ltd');
});
test('short card title preserves whole Unicode characters at the cutoff',()=>{
  const title=context.publicFilingShareTitle('ABC','📈'.repeat(110),'500101');
  assert.equal(Array.from(title).length,95);
  assert.equal(title, '📈'.repeat(88) + '… — ABC');
});
test('rendered OG and X title are short, exact URL and official subject are intact',async()=>{
  const exact='https://bsenexus.in/announcement/example';
  const original='A+B (India) Ltd - 500101 - R&D Updates';
  const html=await context.renderAnnouncementPage({companyName:'A+B (India) Ltd',bseTime:'2026-12-03T18:37:24',subject:original,details:'One verified detail.',scripCode:500101},'example',exact);
  const head=html.split('</head>')[0];
  assert.ok(head.includes('<meta property="og:title" content="R&amp;D Updates — A+B (India) Ltd">'));
  assert.ok(head.includes('<meta name="twitter:title" content="R&amp;D Updates — A+B (India) Ltd">'));
  assert.ok(head.includes(`<meta property="og:url" content="${exact}">`));
  assert.ok(head.includes('06:37:24 PM IST. One verified detail.'));
  assert.ok(head.includes('og:image:alt'));
  assert.ok(html.includes('A+B (India) Ltd - 500101 - R&amp;D Updates'));
});
test('OG dimensions match the existing static PNG',()=>{
  const image=fs.readFileSync('public/og-image.png');
  assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1200,630]);
});
