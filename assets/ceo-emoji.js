(() => {
  'use strict';
  const root = document.getElementById('sg-cheer');
  if (!root) return;
  const endpoint = 'https://stargate.stargate8225.workers.dev/api/ceo-emoji';
  const kinds = [['wave','👋','반가워요'],['heart','💛','응원해요'],['clap','👏','멋져요'],['bulb','💡','배웠어요'],['rocket','🚀','힘내세요']];
  const options = {mode:'cors', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer', redirect:'error'};
  async function request(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(endpoint, {...options, signal:controller.signal,
        ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
      return {status:response.status, data:await response.json()};
    } finally { clearTimeout(timer); }
  }
  async function start() {
    const config = await request();
    if (config.status !== 200 || config.data.enabled !== true) return;
    const title = document.createElement('h3');
    title.textContent = '대표님께 이모지 날리기';
    const row = document.createElement('div');
    row.className = 'sg-options';
    const status = document.createElement('p');
    status.setAttribute('role','status');
    const hint = '이름 없이 한 번에 보내요. 대표님 수신함에 3시간마다 모여요.';
    status.textContent = hint;
    let busy = false;
    function pause(ms) {
      row.setAttribute('aria-busy','false');
      setTimeout(() => {
        busy = false;
        for (const button of row.children) button.removeAttribute('aria-disabled');
        status.textContent = hint;
      },ms);
    }
    for (const [code,icon,label] of kinds) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-analytics-ignore','');
      button.setAttribute('aria-label', label + ' 이모지 보내기');
      const symbol = document.createElement('span');
      symbol.setAttribute('aria-hidden','true');
      symbol.textContent = icon;
      button.append(symbol,label);
      row.append(button);
      button.addEventListener('click',async () => {
        if (busy) return;
        busy = true;
        row.setAttribute('aria-busy','true');
        for (const el of row.children) el.setAttribute('aria-disabled','true');
        status.textContent = '보내는 중…';
        let result;
        try { result = await request({emoji:code}); }
        catch {
          status.textContent = '접수 여부를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.';
          pause(8000);
          return;
        }
        if (result.status === 202 && result.data.accepted === true) {
          status.textContent = icon + ' 마음을 받았어요. 다음 3시간 요약에 담을게요.';
          pause(60000);
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches && symbol.animate) {
            const dx = title.getBoundingClientRect().right - symbol.getBoundingClientRect().right - 6;
            const fly = symbol.cloneNode(true);
            fly.className = 'sg-fly';
            button.append(fly);
            const a = fly.animate([{opacity:1},{transform:'translate(' + dx/2 + 'px,-70px) scale(1.25)',opacity:1,offset:0.6},
              {transform:'translate(' + dx + 'px,-54px) scale(0.4)',opacity:0}],{duration:730,easing:'ease-out'});
            a.onfinish = a.oncancel = () => fly.remove();
          }
        } else if (result.status === 429) {
          status.textContent = '잠시 후 다시 보내 주세요. 같은 네트워크에서는 1분에 한 번 보낼 수 있어요.';
          pause(Math.max(1,Math.min(60,Number(result.data.retry) || 60))*1000);
        } else {
          status.textContent = '지금은 보낼 수 없어요. 잠시 후 다시 시도해 주세요.';
          pause(6000);
        }
      });
    }
    root.replaceChildren(title,row,status);
    root.hidden = false;
  }
  start().catch(() => { root.hidden = true; });
})();
