import React from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/playfair-display/400.css';
import '@fontsource/playfair-display/400-italic.css';
import '@fontsource/playfair-display/600.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/lora/400.css';
import '@fontsource/lora/600.css';
import '@fontsource/lora/700.css';
import '@fontsource/oswald/400.css';
import '@fontsource/oswald/600.css';
import '@fontsource/oswald/700.css';
import '@fontsource/montserrat/400.css';
import '@fontsource/montserrat/600.css';
import '@fontsource/montserrat/700.css';
import '@fontsource/pacifico/400.css';
import '@fontsource/dancing-script/400.css';
import '@fontsource/dancing-script/600.css';
import '@fontsource/dancing-script/700.css';
import './styles.css';
import App from './App';
// The desktop shell hides the title bar of its main window and says so in the URL it loads, so the app reserves
// room for the traffic lights and offers a drag strip. A window it opens keeps the native frame and no such mark.
if (new URLSearchParams(window.location.search).get('titlebar') === 'hidden') document.documentElement.classList.add('is-frameless');
if (new URLSearchParams(location.search).get('render-only') === '1') {
  Object.assign(window, {async renderWorkspace(product:import('../shared/types').Product,view:'front'|'back') {
    const {renderProductMockup}=await import('./lib/product-mockup');
    const canvas=await renderProductMockup(product,{view,maxDimension:2048,strict:true});
    return canvas.toDataURL('image/webp',.92);
  }});
} else createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
