import { memo, useEffect, useRef, useState } from 'react';
import type { Placement, PrintZone, Product, ProductKind, ProductCatalog, PrintSurface } from '../../shared/types';
import { renderProductMockup } from '../lib/product-mockup';
import './editor.css';

export interface ProductPreviewProps {
  catalog?: ProductCatalog;
  templateAssetRevision?: Product['templateAssetRevision'];
  kind: ProductKind;
  color: string;
  mockupBackgroundColor?: string;
  artworkUrl: string;
  placement: Placement;
  view?: 'front' | 'back';
  surfaceId?: string;
  zone?: PrintZone;
  quad?: PrintSurface['quad'];
  exportWidth?: number;
  exportHeight?: number;
  width?: number;
  height?: number;
  // True when artworkUrl holds the selected surface composite; other panels retain their catalog layers.
  compositedArtwork?: boolean;
}

function ProductPreviewImpl({
  catalog,
  templateAssetRevision,
  kind,
  color,
  mockupBackgroundColor = '#e8e6e2',
  artworkUrl,
  placement,
  view = 'front',
  surfaceId,
  zone,
  quad,
  exportWidth = 1800,
  exportHeight = 2400,
  width,
  height,
  compositedArtwork = false,
}: ProductPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderVersion = useRef(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const quadKey = quad ? JSON.stringify(quad) : '';
  const zoneKey = zone ? zone.join(',') : '';

  useEffect(() => {
    const version = ++renderVersion.current;
    setStatus('loading');
    const timer = window.setTimeout(() => {
      setMessage('');
      const previewProduct: Product = {
        id: 'preview',
        catalog,
        templateAssetRevision,
        title: 'Preview',
        kind,
        color,
        mockupBackgroundColor,
        price: 0,
        artworkUrl: view === 'front' ? artworkUrl : '',
        backArtworkUrl: view === 'back' ? artworkUrl : undefined,
        placement,
        backPlacement: view === 'back' ? placement : undefined,
        exportWidth,
        exportHeight,
        createdAt: '',
        status: 'draft',
      };
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const maxDimension = Math.round(Math.max(width ?? 620, height ?? 620) * density);
      void renderProductMockup(previewProduct, { view, surfaceId, maxDimension, zone, quad, compositedArtwork }).then((rendered) => {
        if (version !== renderVersion.current || !canvasRef.current) return;
        const canvas = canvasRef.current;
        canvas.width = rendered.width;
        canvas.height = rendered.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Trình duyệt không hỗ trợ Canvas 2D.');
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(rendered, 0, 0);
        setStatus('ready');
      }).catch((error: unknown) => {
        if (version !== renderVersion.current) return;
        setMessage(error instanceof Error ? error.message : 'Không thể dựng mockup 2D.');
        setStatus('error');
      });
    }, 32);

    return () => {
      window.clearTimeout(timer);
      renderVersion.current += 1;
    };
  }, [catalog, artworkUrl, color, compositedArtwork, exportHeight, exportWidth, height, kind, mockupBackgroundColor, placement.height, placement.rotation, placement.width, placement.x, placement.y, templateAssetRevision, view, surfaceId, width, zoneKey, quadKey]);

  return (
    <div className="pod-preview-host" style={{ width: width ?? '100%', height: height ?? width ?? '100%' }}>
      <canvas className="pod-product-preview" ref={canvasRef} aria-label={`Mockup 2D ${view === 'back' ? 'mặt sau' : 'mặt trước'}`} />
      {status === 'loading' && <div className="pod-preview-state"><span className="pod-preview-spinner" />Đang bám artwork theo bề mặt…</div>}
      {status === 'error' && <div className="pod-preview-state pod-preview-error"><strong>Chưa dựng được mockup</strong><span>{message}</span></div>}
    </div>
  );
}

export const ProductPreview = memo(ProductPreviewImpl);
