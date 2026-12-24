const { versions } = window.searcher;   // typed, thanks to global.d.ts

const info = document.getElementById('info');

// getElementById can return null (element not found), and strict mode makes you handle it
if (info) {
  info.textContent =
    `Electron ${versions.electron} · Chrome ${versions.chrome} · Node ${versions.node}`;
}