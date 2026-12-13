import { useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, LoaderCircle, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { api, type ProviderSetting } from '../lib/api';

const providerLabels: Record<ProviderSetting['provider'], string> = { anthropic: 'Claude / Anthropic', gemini: 'Gemini', openai_compatible: 'OpenAI-compatible endpoint' };

export function SettingsView({ onToast }: { onToast: (message: string) => void }) {
  const [providers, setProviders] = useState<ProviderSetting[]>([]);
  const [provider, setProvider] = useState<ProviderSetting['provider']>('gemini');
  const [displayName, setDisplayName] = useState('Primary document model');
  const [model, setModel] = useState('gemini-2.0-flash');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [allowPaid, setAllowPaid] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  async function refresh() { try { setProviders(await api.providers()); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Provider settings could not be loaded.'); } finally { setLoading(false); } }
  useEffect(() => { void refresh(); }, []);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      await api.addProvider({ provider, displayName, model, apiKey, ...(provider === 'openai_compatible' ? { baseUrl } : {}), allowPaid });
      setApiKey(''); await refresh(); onToast('Provider credential encrypted and stored by the engine.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Provider configuration failed.'); }
    finally { setSaving(false); }
  }
  async function test() {
    setTesting(true); setError('');
    try { const result = await api.testProvider(); onToast(`Synthetic test passed via ${result.provider} / ${result.model} (${result.latencyMs} ms).`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Provider test failed.'); }
    finally { setTesting(false); }
  }
  async function remove(id: string) {
    if (!window.confirm('Remove this encrypted provider credential?')) return;
    try { await api.removeProvider(id); await refresh(); onToast('Provider credential removed.'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Provider could not be removed.'); }
  }
  return <div className="settings-view"><section className="panel settings-panel"><div className="panel-header"><div className="panel-heading-left"><KeyRound size={17} /><h2>Engine-owned document AI</h2></div><span className="review-state status-handoff">Private credentials</span></div><div className="settings-warning"><AlertTriangle size={17} /><p><strong>Zero-cost guard is closed by default.</strong> Current provider free quotas are not verified or enforced by this engine. Keep the cost opt-in unchecked while the $0/month constraint applies. No requests are sent unless an administrator explicitly enables usage-billed calls.</p></div><div className="provider-list">{loading ? <div className="history-empty">Loading provider settings…</div> : providers.length ? providers.map((item) => <div className="provider-row" key={item.id}><span className="provider-mark"><ShieldCheck size={17} /></span><div><strong>{item.displayName}</strong><small>{providerLabels[item.provider]} · {item.model} · key {item.keyConfigured ? 'stored encrypted' : 'missing'}</small></div><span className={item.allowPaid ? 'cost-open' : 'cost-closed'}>{item.allowPaid ? 'Usage enabled' : 'Cost guard closed'}</span><button className="icon-button" onClick={() => void remove(item.id)} aria-label={`Remove ${item.displayName}`}><Trash2 size={15} /></button></div>) : <div className="history-empty">No provider credentials are configured. Manual review remains available.</div>}</div><form className="provider-form" onSubmit={save}><div className="provider-form-title"><Plus size={16} /><strong>Add a provider connection</strong></div><div className="provider-form-grid"><label>Provider<select value={provider} onChange={(event) => { const value = event.target.value as ProviderSetting['provider']; setProvider(value); setModel(value === 'gemini' ? 'gemini-2.0-flash' : value === 'anthropic' ? 'claude-3-5-sonnet-latest' : 'gpt-4o-mini'); }}><option value="gemini">Gemini</option><option value="anthropic">Claude / Anthropic</option><option value="openai_compatible">OpenAI-compatible</option></select></label><label>Display name<input required minLength={2} maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label><label>Model identifier<input required minLength={2} maxLength={140} value={model} onChange={(event) => setModel(event.target.value)} /></label>{provider === 'openai_compatible' && <label>HTTPS API endpoint<input required type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1/chat/completions" /></label>}<label className="provider-wide">Engine-owned API key<input required type="password" autoComplete="new-password" minLength={8} maxLength={500} value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label></div><label className="cost-opt-in"><input type="checkbox" checked={allowPaid} onChange={(event) => setAllowPaid(event.target.checked)} /><span><strong>Allow usage-billed provider requests</strong><small>This is an explicit cost override. It is not a verified free-tier quota or monthly spending cap.</small></span></label>{error && <div className="sign-in-error">{error}</div>}<div className="provider-actions"><button className="button-primary" disabled={saving || !apiKey}>{saving ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />}{saving ? 'Encrypting…' : 'Save provider securely'}</button><button type="button" className="button-outline" disabled={testing || !providers.some((item) => item.allowPaid)} onClick={() => void test()}>{testing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} Run synthetic provider test</button></div></form></section><section className="panel settings-note"><h3>Other integrations</h3><p><strong>Google Drive:</strong> intake is not enabled yet; the scheduled Worker poller currently does not read or change Drive files.</p><p><strong>Gmail:</strong> set Gmail API OAuth secrets and admin recipient addresses in the private Worker environment. Status-only notices can cover uploads, review readiness, processing failures and Fire Counsel receipts/decisions. SMTP is not used.</p><p><strong>Fire Counsel:</strong> the signed, idempotent handoff is a contract only until the separate Fire Counsel intake service is implemented and verified.</p></section></div>;
}
