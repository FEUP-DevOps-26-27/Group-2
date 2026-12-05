import { createMockApp } from './app.js';

const port = Number(process.env.PORT ?? 4000);
createMockApp().listen(port, () => {
  console.log(`mocks listening on :${port} (/places, /tickets, /reviews, /__mock/faults)`);
});
