import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Check, ChevronDown, ChevronRight, Copy, CornerUpRight,
  History, ImageOff, ImagePlus, Loader2, RefreshCw, Upload, X
} from 'lucide-react';
import { getApi } from '../../lib/api';
import { useLibrary } from '../../store/library';
import {
  META_GROUP_LABEL, META_REPLAY_LABEL, metaCanApply, metaImageMime, metaSourceLabel, metaSummaryRows,
  type ImageMetaEntry, type ImageMetaReport
} from '../../lib/image-meta';
import { HistoryImagePicker } from '../ui/HistoryImagePicker';

// 原数据页：读其他人生成的图（或历史图）里内嵌的生成参数，展示全部原始字段，并整组回填到生图。
// 读取全程在主进程本地解析，不调用 AI、不发网络请求；回填口径与拖入图片、历史页「应用到生图」共用 image-meta.ts。

type LoadedReport = ImageMetaReport & { fileName?: string };

const GROUP_ORDER: Array<ImageMetaEntry['group']> = ['generation', 'model', 'image', 'raw'];

/** 复制文本：优先浏览器剪贴板，失败退回主进程复制（与全项目右键复制同一条兜底链路）。 */
async function copyText(api: ReturnType<typeof getApi>, text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ok = await api?.copy(text);
      return ok !== false;
    } catch { return false; }
  }
}

export function MetadataRecoveryView({ onApply }: { onApply: (report: ImageMetaReport) => void }) {
  const api = getApi();
  const toast = useLibrary().toast;
  const [report, setReport] = useState<LoadedReport | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const reqId = useRef(0);
  const copyTimer = useRef<number | null>(null);

  const clearCopied = () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  };

  const copy = async (key: string, text: string, label = '已复制') => {
    const ok = await copyText(api, text);
    if (!ok) { toast('复制失败'); return; }
    setCopiedKey(key);
    clearCopied();
    copyTimer.current = window.setTimeout(() => setCopiedKey(''), 1600);
    toast(label);
  };

  /** 读取一张图片的元数据；previewUrl 用于历史图直接拿现成缩略图。 */
  const readPath = async (filePath: string, previewUrl = '') => {
    if (!api || !filePath) return;
    const id = ++reqId.current;
    setBusy(true);
    setError('');
    setCopiedKey('');
    try {
      // 走主进程统一解析入口（png:read，兼容 PNG / JPG / JPEG / WebP，元数据与隐写都由主进程读）。
      const result = await api.pngRead(filePath);
      if (id !== reqId.current) return;
      if (!result) { setReport(null); setPreview(''); setError('这张图片没有可读的原数据'); return; }
      const fileName = String(result.fileName || filePath.split(/[\\/]/).pop() || '图片');
      setReport({ ...result, fileName });
      setShowRaw(false);
      if (previewUrl) setPreview(previewUrl);
      else {
        setPreview('');
        const b64 = await api.imageBase64(filePath).catch(() => null);
        if (id === reqId.current && b64) setPreview(`data:${metaImageMime(fileName)};base64,${b64}`);
      }
      toast(`已读取 ${fileName} 的原数据`);
    } catch (e: any) {
      if (id !== reqId.current) return;
      setReport(null); setPreview('');
      setError(String(e?.message || e || '读取失败'));
    } finally {
      if (id === reqId.current) setBusy(false);
    }
  };

  const pickImage = async () => {
    if (!api || busy) return;
    try {
      const files = await api.pickImages(false);
      if (files?.[0]) void readPath(files[0]);
    } catch (e: any) { setError(String(e?.message || e)); }
  };

  const onDropFiles = (files: File[]) => {
    if (!api || !files.length) return;
    const file = files[0];
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      setError('只支持 PNG、JPG、JPEG、WebP 图片');
      return;
    }
    const path = api.filePath(file);
    if (!path) { setError('读不到这个文件的路径，请改用「选择图片」'); return; }
    void readPath(path);
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    onDropFiles(Array.from(event.dataTransfer?.files || []));
  };

  const rows = useMemo(() => metaSummaryRows(report), [report]);
  const entries = report?.entries || [];
  const replayItems = useMemo(() => {
    const replay = report?.imported?.replay;
    if (!replay) return [];
    const out: Array<{ key: string; label: string; value: string }> = [];
    const push = (prefix: string, source?: Record<string, any>) => {
      for (const [key, value] of Object.entries(source || {})) {
        if (value === undefined || value === null) continue;
        out.push({
          key: `${prefix}${key}`,
          label: `${prefix}${META_REPLAY_LABEL[key] || key}`,
          value: typeof value === 'boolean' ? (value ? '开' : '关') : String(value)
        });
      }
    };
    push('', replay.parameters);
    push('正面 · ', replay.positive);
    push('负面 · ', replay.negative);
    return out;
  }, [report]);
  const warnings = report?.warnings || [];
  const characters = report?.imported?.charCaptions?.length
    ? report.imported.charCaptions
    : report?.characters || [];
  const hasUseCoords = characters.some((item: any) => item?.useCoords === true);

  return (
    <div className="meta-page">
      <div className="meta-scroll">
        <div className="meta-wrap">
          <header className="meta-hero">
            <div>
              <span className="meta-eyebrow">IMAGE METADATA</span>
              <h2>恢复图片原数据</h2>
              <p>读取 NovelAI、Stable Diffusion WebUI / Forge 与 ComfyUI 图片内嵌参数。</p>
            </div>
            <span className="meta-local-pill"><Check size={13} aria-hidden="true" /> 本地解析 · 零积分 · 不联网</span>
          </header>

          <section className="meta-mode-card" aria-label="读取模式">
            <label className="meta-mode-field">
              <span>读取模式</span>
              <select value="offline" onChange={() => { /* 仅本地离线解析器一种模式 */ }} aria-label="读取模式">
                <option value="offline">完全离线 · 本地解析器</option>
              </select>
            </label>
            <p>本次元数据读取完全离线使用内置解析器，不下载官方资源，也不发送网络请求；部分特殊元数据可能无法读取。</p>
          </section>

          <section className="meta-source-card">
            <div className="meta-source-icon" aria-hidden="true"><History size={18} /></div>
            <div className="meta-source-body">
              <strong>从历史与分组选择</strong>
              <p>直接点击分组中的图片，即可读取并显示其原数据。</p>
            </div>
            <button type="button" className="ghost" onClick={() => setHistoryOpen(true)} disabled={busy}>
              选择历史图片 <ChevronRight size={14} />
            </button>
          </section>

          <section
            className={`meta-drop-card${dragOver ? ' is-drag' : ''}${busy ? ' is-busy' : ''}`}
            onDragOver={event => { event.preventDefault(); event.stopPropagation(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            aria-label="导入原始图片"
          >
            <div className="meta-drop-mark" aria-hidden="true"><ImagePlus size={22} /></div>
            <div className="meta-source-body">
              <strong>导入原始图片</strong>
              <p>拖入或选择 PNG、JPG、JPEG、WebP；全程只在本机读取，不会上传。</p>
              <span className="meta-drop-note">零积分 · 不调用 AI · 不发送网络请求</span>
            </div>
            <button type="button" className="primary" onClick={() => { void pickImage(); }} disabled={busy}>
              {busy ? <Loader2 size={14} className="meta-spin" /> : <Upload size={14} />}
              {busy ? '正在读取…' : report ? '更换图片' : '选择图片'}
            </button>
          </section>

          {error && (
            <div className="meta-error" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <div>
                <strong>读取失败</strong>
                <p>{error}</p>
              </div>
              <button type="button" className="icon-button" title="关闭" aria-label="关闭错误提示" onClick={() => setError('')}><X size={14} /></button>
            </div>
          )}

          {!report && !busy && !error && (
            <p className="meta-empty-hint">还没有选择图片。选一张带内嵌参数的 PNG / JPG / WebP，就能看到它当时用的全部生成设置。</p>
          )}

          {report && (
            <div className="meta-report">
              <aside className="meta-figure-card">
                <div className="meta-figure">
                  {preview
                    ? <img src={preview} alt={report.fileName || '已读取的图片'} />
                    : <span className="meta-figure-empty"><ImageOff size={22} /></span>}
                </div>
                <div className="meta-figure-info">
                  <span className="meta-file-name" title={report.fileName || ''}>{report.fileName || '图片'}</span>
                  <span className="meta-source-badge">{metaSourceLabel(report)}</span>
                </div>
                <div className="meta-figure-actions">
                  <button type="button" className="ghost small" onClick={() => { setReport(null); setPreview(''); setError(''); }}>
                    <RefreshCw size={13} /> 重新读取
                  </button>
                </div>
              </aside>

              <div className="meta-detail">
                <div className="meta-detail-head">
                  <div>
                    <span className="meta-eyebrow">解析结果</span>
                    <h3>{metaSourceLabel(report)}</h3>
                  </div>
                  <div className="meta-detail-actions">
                    <button type="button" className="ghost small" onClick={() => { void copy('prompt', report.prompt || '', '已复制正面提示词'); }}>
                      {copiedKey === 'prompt' ? <Check size={13} /> : <Copy size={13} />} 复制提示词
                    </button>
                    {report.negative && (
                      <button type="button" className="ghost small" onClick={() => { void copy('negative', report.negative || '', '已复制负面提示词'); }}>
                        {copiedKey === 'negative' ? <Check size={13} /> : <Copy size={13} />} 复制负面词
                      </button>
                    )}
                  </div>
                </div>

                {warnings.length > 0 && (
                  <ul className="meta-warnings">
                    {warnings.map((warning, index) => (
                      <li key={index}><AlertTriangle size={13} aria-hidden="true" /> {warning}</li>
                    ))}
                  </ul>
                )}

                <section className="meta-block">
                  <header className="meta-block-head"><h4>将回填的生成参数</h4><span>{rows.length} 项</span></header>
                  {rows.length > 0 ? (
                    <dl className="meta-param-grid">
                      {rows.map(row => (
                        <div className="meta-param-row" key={row.label}>
                          <dt>{row.label}</dt>
                          <dd>{row.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : <p className="muted small-text">这份元数据里没有可回填的采样参数。</p>}
                  <p className="meta-footnote">回填会整段替换当前提示词与负面词，并按原图还原尺寸、模型、采样设置；原图不含参考图本体，当前参考图与图生图底图会被清空。</p>
                </section>

                <section className="meta-block">
                  <header className="meta-block-head">
                    <h4>正面提示词</h4>
                    <span>{String(report.prompt || '').length} 字符</span>
                  </header>
                  <pre className="meta-pre">{report.prompt || '—'}</pre>
                </section>

                {report.negative && (
                  <section className="meta-block">
                    <header className="meta-block-head">
                      <h4>负面提示词</h4>
                      <span>{String(report.negative).length} 字符</span>
                    </header>
                    <pre className="meta-pre">{report.negative}</pre>
                  </section>
                )}

                {characters.length > 0 && (
                  <section className="meta-block">
                    <header className="meta-block-head">
                      <h4>角色提示词</h4>
                      <span>{characters.length} 个 · {hasUseCoords ? '按原坐标固定位置' : 'AI 自动排布'}</span>
                    </header>
                    <div className="meta-chars">
                      {characters.map((item: any, index: number) => (
                        <article className="meta-char" key={item.id || index}>
                          <header>
                            <b>角色 {index + 1}</b>
                            <span className="meta-char-pos">
                              {item.useCoords === true && Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y))
                                ? `坐标 (${Number(item.x).toFixed(2)}, ${Number(item.y).toFixed(2)})`
                                : '自动排布 · 中心 0.50, 0.50'}
                            </span>
                          </header>
                          <pre className="meta-pre">{item.prompt}</pre>
                          {item.negativePrompt && <pre className="meta-pre is-neg">{item.negativePrompt}</pre>}
                        </article>
                      ))}
                    </div>
                  </section>
                )}

                {replayItems.length > 0 && (
                  <section className="meta-block">
                    <header className="meta-block-head">
                      <h4>原采样标记</h4>
                      <span>随请求原样回放</span>
                    </header>
                    <div className="meta-chips">
                      {replayItems.map(item => (
                        <span className="meta-chip" key={item.key}>
                          <b>{item.label}</b> {item.value}
                        </span>
                      ))}
                    </div>
                  </section>
                )}

                <section className="meta-block">
                  <button type="button" className="meta-raw-toggle" onClick={() => setShowRaw(prev => !prev)} aria-expanded={showRaw}>
                    {showRaw ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span>完整原始字段</span>
                    <small>{report.entries?.length || 0} 项</small>
                  </button>
                  {showRaw && (
                    <>
                      <div className="meta-raw-actions">
                        <button type="button" className="ghost small" onClick={() => { void copy('raw-all', report.rawText || '', '已复制全部原数据'); }}>
                          {copiedKey === 'raw-all' ? <Check size={13} /> : <Copy size={13} />} 复制全部原数据
                        </button>
                      </div>
                      {GROUP_ORDER.map(group => {
                        const list = entries.filter(entry => entry.group === group);
                        if (!list.length) return null;
                        return (
                          <div className="meta-raw-group" key={group}>
                            <h5>{META_GROUP_LABEL[group]} <small>{list.length}</small></h5>
                            <div className="meta-raw-list">
                              {list.map((entry, index) => (
                                <div className="meta-raw-row" key={`${entry.key}-${index}`}>
                                  <header>
                                    <span className="meta-raw-key">{entry.key}</span>
                                    <button type="button" className="icon-button meta-raw-copy" title={`复制 ${entry.key}`} aria-label={`复制 ${entry.key}`}
                                      onClick={() => { void copy(`raw-${group}-${entry.key}-${index}`, entry.value, `已复制 ${entry.key}`); }}>
                                      {copiedKey === `raw-${group}-${entry.key}-${index}` ? <Check size={12} /> : <Copy size={12} />}
                                    </button>
                                  </header>
                                  <pre>{entry.value}</pre>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </>
                  )}
                </section>
              </div>
            </div>
          )}

          {report && (
            <footer className="meta-apply-bar">
              <span className="meta-apply-hint">回填后会自动切到生图页；生成前仍可按自己的分段预设重组提示词。</span>
              <button type="button" className="primary" disabled={!metaCanApply(report)} onClick={() => onApply(report)}>
                <CornerUpRight size={14} /> 应用到生图
              </button>
            </footer>
          )}
        </div>
      </div>

      <HistoryImagePicker
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="从历史生成选择图片（读取原数据）"
        onPick={async image => { await readPath(image.abs || image.file, image.url); }}
      />
    </div>
  );
}
