import './styles.css';
import { App } from './app';

const root = document.getElementById('app');
if (root) {
  const app = new App(root);
  app.start();
}

// تسجيل عامل الخدمة (PWA) — في الإنتاج فقط كي لا يعيق التطوير.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* تجاهل فشل التسجيل */
    });
  });
}
