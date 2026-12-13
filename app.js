'use strict';
const modal = document.querySelector('#modal');
const content = document.querySelector('#content');
const entryRoutes = ['story', 'trailer', 'support', 'follow'];
const endings = [
  ['01　/　回声', '信刚落进邮筒，背后就传来她的声音。', '“你又读档了，对吧？”'],
  ['02　/　碎片', '碎纸间掉出一张车票。', '背面写着，别再替我道别了。'],
  ['03　/　同行', '很多年后，我拆开那封信。', '里面是两张并排的车票。']
];
function pauseFilm() {
  content.querySelector('video')?.pause();
}
function show(mode) {
  pauseFilm();
  content.replaceChildren(document.getElementById(mode).content.cloneNode(true));
  modal.dataset.kind = mode;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  content.querySelector('#panelTitle')?.focus({preventScroll:true});
  if (mode === 'trailer') {
    const video = content.querySelector('video');
    video.play().catch(() => {video.controls=true});
  }
}
function end(lines, scene) {
  show('ending');
  content.querySelector('article').dataset.image = scene;
  for (const [i,id] of ['which','panelTitle','finale'].entries()) {
    document.getElementById(id).textContent = lines[i];
  }
  content.querySelector('h2').focus();
}
function close() {
  pauseFilm();
  if (modal.open) modal.close();
  content.replaceChildren();
  if (entryRoutes.includes(location.hash.slice(1))) {
    history.replaceState(null,'',location.pathname+location.search);
  }
}
function route() {
  const key = location.hash.slice(1);
  if (entryRoutes.includes(key)) show(key);
  else if (modal.open) close();
}
window.addEventListener('hashchange',route);
modal.addEventListener('cancel', e => {e.preventDefault();close()});
modal.addEventListener('click', e => {
  if (e.target === modal || e.target.closest('.close')) return close();
  const btn = e.target.closest('button');
  if (!btn) return;
  const {path,mode} = btn.dataset;
  if (mode) show(mode);
  if (path!==undefined) end(endings[Number(path)],['rail','letter','smile'][Number(path)]);
});
content.addEventListener('submit',e=>{
  e.preventDefault();
  const form=e.target, fields=['choice','reply'].map(k=>form.elements.namedItem(k));
  const empty=fields.find(i=>!i.value.trim());
  if(empty){empty.setCustomValidity('写下一句话再继续。');empty.reportValidity();return}
  const [choice,reply]=fields.map(i=>i.value.trim());
  const line=choice===fields[0].defaultValue && reply===fields[1].defaultValue?'\n“那就一起等到天亮。”':'';
  end(['04　/　你的结局',choice,'“'+reply+'”'+line],'smile');
});
content.addEventListener('input',e=>{if(e.target.setCustomValidity)e.target.setCustomValidity('')});
route();