// News: headlines for your stocks, or the market in general.
import { getNews } from '../api.js';
import { state, openPositions } from '../store.js';
import { newsItem, emptyState, skeletonRows } from './shared.js';

let tab = 'mine';

export function mount(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>News</h1><div class="page-sub muted">Headlines from Yahoo Finance</div></div>
      <div class="segmented" role="tablist" id="newsTabs">
        <button role="tab" data-k="mine">Your stocks</button><button role="tab" data-k="market">Market</button>
      </div>
    </div>
    <section class="panel"><div id="newsList" class="news-list big"></div></section>`;

  const mine = () => [...new Set([
    ...openPositions().sort((a, b) => b.cost - a.cost).map((p) => p.symbol),
    ...state.watchlist,
  ])].filter((s) => !s.startsWith('^')).slice(0, 8);

  const render = async () => {
    root.querySelectorAll('#newsTabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.k === tab)));
    const box = root.querySelector('#newsList');
    const symbols = tab === 'mine' ? mine() : [];
    if (tab === 'mine' && !symbols.length) {
      box.innerHTML = emptyState('No stocks yet', 'Add holdings or watchlist symbols to see news about them.');
      return;
    }
    box.innerHTML = skeletonRows(6);
    const current = tab;
    try {
      const news = await getNews(symbols);
      if (current !== tab) return;
      box.innerHTML = news.map((n) => newsItem(n)).join('') || emptyState('No headlines', 'Try again later.');
    } catch {
      if (current === tab) box.innerHTML = emptyState('Couldn\'t load news', 'Check your connection and try again.');
    }
  };
  root.querySelectorAll('#newsTabs button').forEach((b) => b.onclick = () => { tab = b.dataset.k; render(); });
  render();
  return {};
}

export const title = 'News';
