import { getSetting, setSetting } from '../db';
import { SORT_OPTIONS, isSortKey } from '../lib/sort';
import { setState } from '../state';

export async function initSort(): Promise<void> {
  const select = document.getElementById('sort') as HTMLSelectElement;
  for (const { key, label } of SORT_OPTIONS) select.add(new Option(label, key));

  const saved = await getSetting('sortBy');
  if (isSortKey(saved)) {
    select.value = saved;
    setState({ sortBy: saved });
  }

  select.addEventListener('change', () => {
    const key = select.value;
    if (!isSortKey(key)) return;
    setState({ sortBy: key });
    void setSetting('sortBy', key);
  });
}
