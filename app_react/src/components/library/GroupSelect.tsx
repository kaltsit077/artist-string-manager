import { useMemo } from 'react';
import { groupFullPath, groupLabel, groupTargets } from '../../lib/domain';
import { useLibrary } from '../../store/library';
import { SearchSelect } from '../ui/SearchSelect';

/**
 * 目标分组选择器：全项目唯一一处「把词条写到哪个分组」的控件。
 *
 * 选项来自 `domain#groupTargets`（只列可写分组，带完整路径），所以三级以上目录也能直接选到；
 * 不要再写「目标目录 + 目标文件夹」两段下拉，也不要各处自己拼 categoryOptions。
 * 文字取「分组名」，第二行是父级路径：同名子分组（画师/2D、画师/油画）靠这一行区分。
 */
export function GroupSelect(props: {
  value: string;
  onChange: (key: string) => void;
  /** 只要某一部分分组时传判据（如归档：画面质量卡不列画师分组）。 */
  filter?: (name: string) => boolean;
  /** 明确要排除的分组（如「移动到分组」不能移到自己）。 */
  exclude?: string[];
  /** 可写清单之外再补的分组（如导入的整串允许存进「整合串」）。 */
  extra?: string[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const {
    value, onChange, filter, exclude = [], extra = [], placeholder = '选择目标分组…',
    searchPlaceholder = '搜索分组名或路径…', emptyText = '没有可写入的分组', ariaLabel, disabled
  } = props;
  const { groups, sections } = useLibrary();

  const options = useMemo(() => {
    const list = groupTargets(groups, sections)
      .filter(item => !exclude.includes(item.key) && (!filter || filter(item.key)))
      .map(item => ({ key: item.key, label: item.label, hint: item.hint || undefined }));
    // 补进来的分组照旧带完整路径；已在清单里的不重复。
    for (const key of extra) {
      if (!groups[key] || list.some(item => item.key === key)) continue;
      const full = groupFullPath(groups, sections, key);
      const label = groupLabel(groups, key);
      list.push({ key, label, hint: full.endsWith(label) ? full.slice(0, full.length - label.length).trim() : full });
    }
    return list;
  }, [groups, sections, exclude, extra, filter]);

  return (
    <SearchSelect
      value={value}
      onChange={onChange}
      options={options}
      placeholder={placeholder}
      searchPlaceholder={searchPlaceholder}
      emptyText={emptyText}
      ariaLabel={ariaLabel}
      disabled={disabled}
    />
  );
}
