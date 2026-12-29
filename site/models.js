// The model of each agent: another one is chosen, and what a month costs follows. The amounts are those of page.ts, worked
// out with the prices of Ava herself.

export function runModels(bench) {
  const french = document.documentElement.lang === 'fr';
  const dollars = (amount) => (french ? `${amount.toFixed(2).replace('.', ',')}\u00a0$` : `$${amount.toFixed(2)}`);
  const rows = [...bench.querySelectorAll('li')].map((row) => ({ select: row.querySelector('select'), bar: row.querySelector(':scope > svg'), month: row.querySelector('.month') }));
  // As it is shown, to the cent: the sum is the one that anybody would find.
  const costOf = ({ select }) => Number(Number(select.selectedOptions[0].dataset.month).toFixed(2));

  const refresh = () => {
    for (const row of rows) {
      const cost = costOf(row);
      row.month.textContent = dollars(cost);
      row.bar.querySelector('.spent').setAttribute('width', String(cost && Math.max(0.8, (cost / Number(row.bar.dataset.most)) * 100)));
    }
    bench.querySelector('.sum strong').textContent = dollars(rows.reduce((sum, row) => sum + costOf(row), 0));
  };
  for (const { select } of rows) {
    select.disabled = false;
    select.addEventListener('change', refresh);
  }
  // A page that comes back from the history keeps the choices that were made.
  refresh();
}
