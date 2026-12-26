import axios from 'axios';
import { resolveDeploymentUrls } from '../config/deploymentUrls.js';
const api = axios.create({ baseURL: resolveDeploymentUrls(import.meta.env, import.meta.env.PROD).apiUrl, timeout: 10000 });
api.interceptors.request.use(config => { const token = localStorage.getItem('krikbuzz-token'); if (token) config.headers.Authorization = `Bearer ${token}`; return config; });
export default api;
