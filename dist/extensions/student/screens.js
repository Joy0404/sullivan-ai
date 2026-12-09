// Display one task at a time without moving forms, restarting media, or losing drafts.
export class PanelScreens {
  constructor(root, onChange = () => {}) {
    this.root = root;
    this.onChange = onChange;
    this.pages = new Map();
    this.history = [];
    this.active = null;
    this.masked = new Set();
    this.backButton = document.createElement('button');
    this.backButton.type = 'button';
    this.backButton.className = 'secondary screen-back';
    this.backButton.textContent = '이전으로';
    this.backButton.hidden = true;
    root.prepend(this.backButton);
    this.backButton.addEventListener('click', () => this.back());
  }
  register(page, {heading, trigger, label, menu, automatic = true} = {}) {
    heading ||= page.querySelector('h2,h3,h4,h5');
    heading.tabIndex = -1;
    heading.classList.add('screen-title');
    if (heading.id && !page.hasAttribute('aria-labelledby')) page.setAttribute('aria-labelledby', heading.id);
    if (!page.id) page.id = heading.id + '-screen';
    if (!trigger && automatic) {
      trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.textContent = label || heading.textContent;
      if (menu) menu.append(trigger);
      else page.before(trigger);
      trigger.addEventListener('click', () => this.show(page, {origin:trigger}));
    }
    trigger?.setAttribute('aria-controls', page.id);
    this.pages.set(page, {heading, trigger, hideWhenUnavailable:automatic});
    return trigger;
  }
  disclosures(container) {
    for (const detail of container.querySelectorAll('details')) {
      const summary = detail.querySelector(':scope > summary');
      if (!summary) continue;
      const title = summary.textContent.trim().replace(/ 펼치기$/, '');
      const page = document.createElement('section');
      const parent = detail.parentElement.closest('section')?.querySelector('h2,h3,h4,h5');
      const level = Math.min(6, Number(parent?.tagName.slice(1) || 2) + 1);
      const name = document.createElement('h' + level);
      name.textContent = title;
      name.id = this.root.id + '-topic-' + (++PanelScreens.serial);
      page.setAttribute('aria-labelledby', name.id);
      page.id = detail.id || name.id + '-screen';
      summary.remove();
      page.append(name, ...detail.childNodes);
      detail.replaceWith(page);
      this.register(page, {heading:name});
    }
  }
  owner(element) {
    for (let child = element; child && this.root.contains(child); child = child.parentElement) {
      if (this.pages.has(child)) return child;
    }
    return null;
  }
  render() {
    for (const element of this.masked) element.classList.remove('screen-hidden');
    this.masked.clear();
    const hide = element => {
      element.classList.add('screen-hidden');
      this.masked.add(element);
    };
    for (const [page, {trigger,hideWhenUnavailable}] of this.pages) {
      if (!this.root.contains(page)) {
        this.pages.delete(page);
        continue;
      }
      if (!page.contains(this.active)) hide(page);
      else if (trigger) hide(trigger);
      if (page.hidden && hideWhenUnavailable && trigger && !trigger.hasAttribute('data-task')) hide(trigger);
    }
    for (let child = this.active; this.root.contains(child) && child !== this.root; child = child.parentElement) {
      for (const sibling of child.parentElement.children) {
        if (sibling !== child && sibling !== this.backButton && !sibling.matches('dialog,[data-screen-persist]')) hide(sibling);
      }
    }
    this.backButton.hidden = !this.history.length;
  }
  show(page, {focus = true, origin = document.activeElement} = {}) {
    if (page !== this.active) {
      this.history.push({page:this.active, origin});
      this.active = page;
    }
    this.onChange(page);
    this.render();
    if (focus) this.heading(page)?.focus();
  }
  heading(page) {
    const entry=this.pages.get(page);
    return entry?.heading.isConnected ? entry.heading : page?.querySelector('h2,h3,h4,h5');
  }
  focus(element) {
    const page = this.owner(element);
    if (page !== this.active) this.show(page, {focus:false});
    element.focus();
  }
  back() {
    if (!this.history.length) return;
    // A task is hidden while another task owns the view. Its launcher can
    // restore it. Deleted items and closed confirmation panels cannot return.
    const available = page => this.root.contains(page) &&
      (!page.hidden || this.pages.get(page)?.trigger?.hasAttribute('data-task'));
    let entry;
    do { entry = this.history.pop(); }
    while (entry.page && !available(entry.page) && this.history.length);
    this.active = entry.page && available(entry.page) ? entry.page : null;
    this.onChange(this.active);
    this.render();
    const fallback = this.heading(this.active) || this.root.querySelector('h2');
    (entry.origin?.isConnected && entry.origin.getClientRects().length && !entry.origin.disabled ? entry.origin : fallback)?.focus();
  }
  reset() {
    this.history = [];
    this.active = null;
    this.onChange(null);
    this.render();
  }
}
PanelScreens.serial = 0;
