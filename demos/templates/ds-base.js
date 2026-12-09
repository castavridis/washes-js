// ds-base.js — in the original design-system export this loaded the DS's
// tokens.css and component bundle from the bound _ds tree. Here the templates
// live inside the Washes repo, so it loads the local token sheet (every token
// the pages read) plus the landing page's webfonts; offline the font links
// simply fall back to the stacks declared in tokens.css.
(() => {
  const sheets = [
    '../tokens.css',
    'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;1,300;1,400;1,500&family=Crimson+Pro:wght@300;400;500&display=swap',
  ];
  for (const href of sheets) {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  }
})();
