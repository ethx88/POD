import {useEffect, useState} from 'react';
import {CheckCircle2, Globe2, PlugZap, Save} from 'lucide-react';
import {api} from '../lib/api';
import {useStudio} from '../studio';

type StorefrontConnectionState = {
  url: string;
  hasSecret: boolean;
  source: 'saved' | 'environment' | 'none';
};

const SOURCE_LABEL: Record<StorefrontConnectionState['source'], string> = {
  saved: 'Đã lưu trong ứng dụng',
  environment: 'Đang dùng biến môi trường',
  none: 'Chưa cấu hình',
};

function isHttpsUrl(value: string) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export function StorefrontConnection() {
  const {notify} = useStudio();
  const [connection, setConnection] = useState<StorefrontConnectionState>({url: '', hasSecret: false, source: 'none'});
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    let active = true;
    api<StorefrontConnectionState>('/api/storefront/connection')
      .then((result) => {
        if (!active) return;
        setConnection(result);
        setUrl(result.url);
      })
      .catch((cause) => {
        if (active) notify((cause as Error).message, {error: true});
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [notify]);

  async function save() {
    const endpoint = url.trim();
    if (!isHttpsUrl(endpoint)) {
      notify('Storefront endpoint phải là URL HTTPS hợp lệ.', {error: true});
      return;
    }
    setBusy(true);
    setVerified(false);
    try {
      await api('/api/storefront/connection', {
        url: endpoint,
        ...(secret ? {secret} : {}),
      });
      const result = await api<StorefrontConnectionState>('/api/storefront/connection');
      setConnection(result);
      setUrl(result.url);
      setSecret('');
      notify('Đã lưu kết nối storefront an toàn.');
    } catch (cause) {
      notify((cause as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setVerified(false);
    try {
      const result = await api<{ok: true; message: string}>('/api/storefront/connection/test', {});
      setVerified(true);
      notify(result.message);
    } catch (cause) {
      notify((cause as Error).message, {error: true});
    } finally {
      setBusy(false);
    }
  }

  const hasConfiguredSecret = connection.hasSecret || secret.length > 0;

  return (
    <>
      <div className="section-head"><h2>Storefront Cloudflare</h2><span className="note">{SOURCE_LABEL[connection.source]}</span></div>
      <div className="panel">
        <div style={{display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 14}}>
          <Globe2 size={22} style={{color: 'var(--olive)', flexShrink: 0}} />
          <div>
            <strong>Trang cá nhân hóa dành cho khách hàng</strong>
            <p className="subtle" style={{marginTop: 4}}>Kết nối endpoint Cloudflare HTTPS và token quản trị dùng để phát hành template lên Shopify.</p>
          </div>
        </div>
        <div className="field-row">
          <label className="field">Storefront endpoint HTTPS
            <input
              type="url"
              inputMode="url"
              placeholder="https://storefront.example.com"
              value={url}
              disabled={loading || busy}
              onChange={(event) => { setUrl(event.target.value); setVerified(false); }}
            />
          </label>
          <label className="field">Admin token
            <input
              type="password"
              autoComplete="new-password"
              placeholder={connection.hasSecret ? 'Đã lưu token, để trống để giữ nguyên' : 'Nhập admin token'}
              value={secret}
              disabled={loading || busy}
              onChange={(event) => { setSecret(event.target.value); setVerified(false); }}
            />
          </label>
        </div>
        <div style={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12}}>
          <button type="button" className="button" disabled={loading || busy || !url.trim()} onClick={save}><Save size={15} />Lưu storefront</button>
          <button type="button" className="button dark" disabled={loading || busy || !connection.url || !connection.hasSecret} onClick={test}><PlugZap size={15} />Kiểm tra</button>
          {verified ? (
            <span style={{display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 'auto', color: 'var(--olive)', fontSize: 12}}><CheckCircle2 size={15} />Kết nối vừa được xác minh</span>
          ) : (
            <span className="subtle" style={{marginLeft: 'auto'}}>{hasConfiguredSecret ? 'Token được che và không hiển thị lại.' : 'Cần endpoint và admin token để kiểm tra.'}</span>
          )}
        </div>
      </div>
    </>
  );
}
