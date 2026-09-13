import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],server:{port:5173,strictPort:true,watch:{ignored:['**/release*/**','**/artifacts/**']},proxy:{'/api':'http://127.0.0.1:4318','/assets':'http://127.0.0.1:4318','/customize':'http://127.0.0.1:4318','/storefront':'http://127.0.0.1:4318'}},build:{sourcemap:true}});
