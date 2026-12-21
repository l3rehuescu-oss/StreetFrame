const authDialog = document.querySelector("#auth-dialog");
const codeDialog = document.querySelector("#code-dialog");
const legalDialog = document.querySelector("#legal-dialog");
const authPanel = document.querySelector("#auth-panel");
const galleryPanel = document.querySelector("#gallery-panel");
const workspace = document.querySelector("#workspace");
const priceText = (cents) => new Intl.NumberFormat(language === "es" ? "es-ES" : "en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(cents / 100);
let currentUser = null;
let galleryData = null;
let selectedPackage = null;
let checkoutEnabled = false;
let financeData = null;
let supportEmail = "";
let translations = {};
let language = "en";
let activeLegalKind = null;

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function translate(key, fallback = key) {
  return translations[key] || fallback;
}

async function setLanguage(nextLanguage) {
  language = ["en", "es"].includes(nextLanguage) ? nextLanguage : "en";
  const response = await fetch(`/locales/${language}.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error("Language catalog could not be loaded.");
  translations = await response.json();
  document.documentElement.lang = language;
  document.title = language === "es" ? "STREETFRAME — guarda el momento" : "STREETFRAME — keep the moment";
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    const text = translations[element.dataset.i18n];
    if (text) element.textContent = text;
  });
  document.querySelectorAll("[data-i18n-html]").forEach((element) => {
    const text = translations[element.dataset.i18nHtml];
    if (text) element.innerHTML = text;
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
    const text = translations[element.dataset.i18nPlaceholder];
    if (text) element.placeholder = text;
  });
  document.querySelectorAll("#language-select,#language-select-mobile").forEach((select) => { select.value = language; });
  localStorage.setItem("streetframe-language", language);
  if (galleryData && codeDialog.open) renderGallery();
  if (legalDialog.open && activeLegalKind) renderLegal(activeLegalKind);
  if (currentUser && !workspace.hidden) {
    if (currentUser.role === "admin") await renderAdmin();
    else await renderPhotographer();
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...options.headers },
  });
  const type = response.headers.get("content-type") || "";
  const data = type.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || "Something went wrong. Please try again.");
  return data;
}

function showAuth(mode = "login") {
  const adminOnly = mode === "admin";
  const register = mode === "register";
  const eyebrow = adminOnly ? translate("auth.adminEyebrow", "PLATFORM ADMINISTRATION") : register ? translate("auth.registerEyebrow", "PHOTOGRAPHER APPLICATION") : translate("auth.loginEyebrow", "PHOTOGRAPHER ACCESS");
  const title = adminOnly ? translate("auth.adminTitle", "Admin log in.") : register ? translate("auth.registerTitle", "Join the frame.") : translate("auth.loginTitle", "Welcome back.");
  const lede = adminOnly ? translate("auth.adminLede", "This area is restricted to authorised STREETFRAME administrators.") : register ? translate("auth.registerLede", "Apply to join a growing community of independent photographers.") : translate("auth.loginLede", "Manage your sessions, galleries and earnings.");
  authPanel.innerHTML = `
    <p class="eyebrow">${escapeHTML(eyebrow)}</p>
    <h2>${escapeHTML(title)}</h2>
    <p class="dialog-lede">${escapeHTML(lede)}</p>
    <form class="form-stack" id="auth-form">
      ${register ? `<label>${escapeHTML(translate("auth.displayName", "Display name"))}<input name="displayName" autocomplete="name" minlength="2" maxlength="80" required></label>` : ""}
      <label>${escapeHTML(translate("auth.email", "Email address"))}<input name="email" type="email" autocomplete="email" required></label>
      <label>${escapeHTML(translate("auth.password", "Password"))}<input name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="${register ? "12" : "1"}" required></label>
      <p class="dialog-message" id="auth-error" role="status"></p>
      <button class="button button-dark" type="submit">${escapeHTML(translate(register ? "auth.apply" : "auth.login", register ? "Submit application" : "Log in"))} <span>↗</span></button>
    </form>
    ${!adminOnly ? `${!register ? `<p class="switch-auth"><button type="button" data-forgot-password>${escapeHTML(translate("auth.forgot", "Forgot your password?"))}</button></p>` : ""}<p class="switch-auth">${escapeHTML(translate(register ? "auth.already" : "auth.new", register ? "Already have an account?" : "New to STREETFRAME?"))} <button type="button" data-switch-auth="${register ? "login" : "register"}">${escapeHTML(translate(register ? "auth.switchLogin" : "auth.switchApply", register ? "Log in" : "Apply to join"))}</button></p>` : ""}
    ${register ? `<p class="workspace-note">${escapeHTML(translate("auth.reviewNote", "Applications are reviewed by the STREETFRAME team. You can sign in to check your application status while it is under review."))}</p>` : ""}`;
  if (!authDialog.open) authDialog.showModal();
}

function showPasswordResetRequest() {
  authPanel.innerHTML = `<p class="eyebrow">${escapeHTML(translate("auth.recoveryEyebrow", "ACCOUNT RECOVERY"))}</p><h2>${escapeHTML(translate("auth.recoveryTitle", "Reset your password."))}</h2><p class="dialog-lede">${escapeHTML(translate("auth.recoveryLede", "Enter your photographer account email. If it is registered, we’ll send a one-time reset link."))}</p><form class="form-stack" id="reset-request-form"><label>${escapeHTML(translate("auth.email", "Email address"))}<input name="email" type="email" autocomplete="email" required></label><p class="dialog-message" id="reset-message" role="status"></p><button class="button button-dark" type="submit">${escapeHTML(translate("auth.sendReset", "Send reset link"))} <span>↗</span></button></form><p class="switch-auth"><button type="button" data-switch-auth="login">${escapeHTML(translate("auth.switchLogin", "Back to log in"))}</button></p>`;
  if (!authDialog.open) authDialog.showModal();
}

function showPasswordResetConfirm(token) {
  authPanel.innerHTML = `<p class="eyebrow">${escapeHTML(translate("auth.recoveryEyebrow", "ACCOUNT RECOVERY"))}</p><h2>${escapeHTML(translate("auth.newPasswordTitle", "Choose a new password."))}</h2><p class="dialog-lede">${escapeHTML(translate("auth.newPasswordLede", "Reset links expire after one hour and can only be used once."))}</p><form class="form-stack" id="reset-confirm-form"><input type="hidden" name="token" value="${escapeHTML(token)}"><label>${escapeHTML(translate("auth.newPassword", "New password"))}<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><p class="dialog-message" id="reset-message" role="status"></p><button class="button button-dark" type="submit">${escapeHTML(translate("auth.updatePassword", "Update password"))} <span>↗</span></button></form>`;
  if (!authDialog.open) authDialog.showModal();
}

async function loadDashboard() {
  const { user } = await api("/api/me");
  currentUser = user;
  if (!user) {
    document.body.classList.remove("workspace-mode");
    workspace.hidden = true;
    return;
  }
  document.body.classList.add("workspace-mode");
  document.querySelector("main").hidden = true;
  document.querySelector(".site-footer").hidden = true;
  workspace.hidden = false;
  if (user.role === "admin") await renderAdmin();
  else await renderPhotographer();
}

async function renderPhotographer(search = "") {
  const { sessions } = await api(`/api/photographer/sessions?q=${encodeURIComponent(search)}`);
  financeData = await api("/api/photographer/finance");
  const { profile } = await api("/api/photographer/profile");
  const approved = currentUser.status === "approved";
  workspace.innerHTML = `
    <div class="workspace-head">
      <div class="workspace-identity">${profile.profilePhotoUrl ? `<img class="profile-avatar" src="${profile.profilePhotoUrl}?v=${Date.now()}" alt="">` : ""}<div><p class="eyebrow">${escapeHTML(translate("dashboard.photographerStudio", "PHOTOGRAPHER STUDIO"))} / ${escapeHTML(translate(`status.${currentUser.status}`, currentUser.status.toUpperCase()))}</p><h1>${escapeHTML(translate("dashboard.greeting", "Good to see you, {name}.").replace("{name}", profile.displayName.split(" ")[0]))}</h1><p class="dialog-lede">${escapeHTML(approved ? translate("dashboard.approvedLede", "Your sessions and sales, all in one place.") : translate("dashboard.pendingLede", "Your application is being reviewed. Session publishing unlocks after approval."))}</p></div></div>
      <div class="workspace-actions"><button data-finance>${escapeHTML(translate("dashboard.financials", "Financials"))}</button><button data-logout>${escapeHTML(translate("dashboard.logout", "Log out"))} ↗</button></div>
    </div>
    <div class="stats-row">
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.pendingPayouts", "PENDING PAYOUTS"))}</span><strong>${priceText(financeData.payouts.pendingCents)}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.completedPayouts", "COMPLETED PAYOUTS"))}</span><strong>${priceText(financeData.payouts.completedCents)}</strong></div>
    </div>
    ${!approved ? `<div class="workspace-note">${escapeHTML(translate("dashboard.reviewNotice", "You can prepare your profile while the team reviews your application. You cannot publish sessions or accept payments until approved."))}</div>` : ""}
    ${approved ? `<div class="connect-panel workspace-note">${currentUser.stripeOnboardingComplete ? escapeHTML(translate("dashboard.connectReady", "Stripe Connect is ready for marketplace payments.")) : checkoutEnabled ? `<button class="connect-button" type="button" data-connect>${escapeHTML(translate("dashboard.connect", "Complete Stripe Connect onboarding"))} ↗</button>` : escapeHTML(translate("dashboard.connectUnavailable", "Stripe onboarding will be available when STREETFRAME connects its payment account."))}</div>` : ""}
    <div class="stats-row">
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.sessions", "SESSIONS"))}</span><strong>${sessions.length}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.verifiedSales", "VERIFIED SALES"))}</span><strong>${priceText(financeData.summary.salesCents)}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.yourShare", "YOUR 90% SHARE"))}</span><strong>${priceText(financeData.summary.earningsCents)}</strong></div>
    </div>
    <div class="workspace-grid">
      <section class="workspace-card">
        <p class="eyebrow">${escapeHTML(translate("dashboard.newSession", "NEW SESSION"))}</p><h2>${escapeHTML(translate("dashboard.createSession", "Create a session"))}</h2><p>${escapeHTML(translate("dashboard.createSessionHelp", "Create the private code before you leave your customer. The code is shown once so you can share it with them."))}</p>
        ${approved ? `<form class="form-stack" id="session-form"><label>${escapeHTML(translate("dashboard.sessionName", "Session name"))}<input name="title" placeholder="${escapeHTML(translate("dashboard.sessionPlaceholder", "A morning in El Born"))}" minlength="2" maxlength="100" required></label><label>${escapeHTML(translate("dashboard.locationOptional", "Location (optional)"))}<input name="location" placeholder="${escapeHTML(translate("dashboard.locationPlaceholder", "Barcelona, Spain"))}" maxlength="100"></label><p class="dialog-message" id="session-error" role="status"></p><button class="button button-dark" type="submit">${escapeHTML(translate("dashboard.createSession", "Create session"))} <span>↗</span></button></form>` : ""}
      </section>
      <section class="workspace-card">
        <p class="eyebrow">${escapeHTML(translate("dashboard.yourWork", "YOUR WORK"))}</p><h2>${escapeHTML(translate("dashboard.sessions", "Sessions"))} <span class="status-pill">${sessions.length}</span></h2>
        <form class="session-search" id="session-search"><input name="q" value="${escapeHTML(search)}" placeholder="${escapeHTML(translate("dashboard.search", "Search title, date or code"))}" aria-label="${escapeHTML(translate("dashboard.searchSessions", "Search sessions"))}"><button type="submit">${escapeHTML(translate("dashboard.searchButton", "Search"))}</button></form>
        <div class="session-list">${sessions.length ? sessions.map(renderSessionCard).join("") : `<div class="empty-state">${escapeHTML(translate("dashboard.noSessions", "No sessions yet. Create your first session when your application is approved."))}</div>`}</div>
      </section>
    </div>
    <section class="workspace-card workspace-section-spaced">
      <p class="eyebrow">${escapeHTML(translate("dashboard.yourAccount", "YOUR ACCOUNT"))}</p><h2>${escapeHTML(translate("profile.title", "Photographer profile"))}</h2>
      <form class="form-stack profile-form" id="profile-form">
        <label>${escapeHTML(translate("profile.name", "Display name"))}<input name="displayName" value="${escapeHTML(profile.displayName)}" minlength="2" maxlength="80" required></label>
        <label>${escapeHTML(translate("profile.contact", "Contact information"))}<input name="contactInfo" value="${escapeHTML(profile.contactInfo)}" maxlength="500" placeholder="${escapeHTML(translate("profile.contactPlaceholder", "Phone, website or other contact details"))}"></label>
        <button class="button button-dark" type="submit">${escapeHTML(translate("profile.save", "Save profile"))}</button><p class="dialog-message" id="profile-message" role="status"></p>
      </form>
      <label class="avatar-upload">${escapeHTML(translate("profile.photo", "Upload profile photograph"))}<input id="avatar-input" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png"></label>
      <p class="small-note">${escapeHTML(translate("profile.photoHelp", "Profile photographs are private account files; JPEG or PNG, up to 5 MB."))}</p>
    </section>
    <div id="finance-panel"></div>
    <div id="code-once"></div>`;
  bindWorkspace();
}

function renderSessionCard(session) {
  const location = session.location ? ` · ${escapeHTML(session.location)}` : "";
  const date = new Date(session.createdAt).toLocaleDateString(language === "es" ? "es-ES" : "en-GB");
  const uploadLabel = session.photoCount ? translate("session.addPhotos", "Add more JPEGs") : translate("session.uploadPhotos", "Upload JPEGs");
  return `<article class="session-card">
    <div><h3>${escapeHTML(session.title)}</h3><p>${date}${location} · ${session.photoCount} ${escapeHTML(translate("session.photoCount", "photos"))} · ${priceText(session.salesCents)} ${escapeHTML(translate("session.sales", "sales"))}</p></div>
    <span class="status-pill">${escapeHTML(translate(`status.${session.status}`, session.status.replaceAll("_", " ")))}</span>
    <div class="session-controls">
      <label>${uploadLabel}<input type="file" accept="image/jpeg,.jpg,.jpeg" multiple data-upload="${session.id}" ${["published", "archived", "expired"].includes(session.status) ? "disabled" : ""}></label>
      ${session.photoCount ? `<button class="primary-mini" data-publish="${session.id}" ${session.status === "published" ? "disabled" : ""}>${escapeHTML(translate(session.status === "published" ? "session.published" : "session.publish", session.status === "published" ? "Published" : "Publish gallery"))}</button>` : ""}
      ${session.status !== "archived" ? `<button data-archive="${session.id}">${escapeHTML(translate("session.archive", "Archive"))}</button>` : ""}
      <button data-edit-session="${session.id}" data-title="${escapeHTML(session.title)}" data-location="${escapeHTML(session.location)}" ${["archived", "expired"].includes(session.status) ? "disabled" : ""}>${escapeHTML(translate("session.edit", "Edit details"))}</button>
      <span class="upload-status" id="upload-${session.id}" role="status"></span>
      <small>${escapeHTML(translate("session.codeEnding", "Code ending"))} ···· ${escapeHTML(session.codeSuffix)} · ${escapeHTML(translate("session.publishBy", "Publish by"))} ${new Date(session.publishDeadline).toLocaleString(language === "es" ? "es-ES" : "en-GB")} · ${escapeHTML(translate("session.closes", "Gallery closes"))} ${new Date(session.expiresAt).toLocaleDateString(language === "es" ? "es-ES" : "en-GB")}</small>
    </div>
  </article>`;
}

async function renderAdmin() {
  const data = await api("/api/admin/overview");
  workspace.innerHTML = `
    <div class="workspace-head">
      <div><p class="eyebrow">${escapeHTML(translate("admin.eyebrow", "STREETFRAME / ADMINISTRATION"))}</p><h1>${escapeHTML(translate("admin.title", "Platform overview."))}</h1><p class="dialog-lede">${escapeHTML(translate("admin.lede", "Review photographers, sessions, payments and platform activity."))}</p></div>
      <div class="workspace-actions"><button data-logout>${escapeHTML(translate("dashboard.logout", "Log out"))} ↗</button></div>
    </div>
    <div class="stats-row">
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.verifiedSales", "VERIFIED SALES"))}</span><strong>${priceText(data.revenue.salesCents)}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("admin.commission", "10% PLATFORM COMMISSION"))}</span><strong>${priceText(data.revenue.commissionCents)}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("dashboard.pendingPayouts", "PENDING PAYOUTS"))}</span><strong>${priceText(data.pendingPayouts)}</strong></div>
      <div class="stat-box"><span>${escapeHTML(translate("admin.storage", "PRIVATE STORAGE"))}</span><strong>${(data.storageBytes / 1024 / 1024).toFixed(1)} MB</strong></div>
    </div>
    <section class="workspace-card"><p class="eyebrow">${escapeHTML(translate("admin.accountsEyebrow", "APPLICATIONS & ACCOUNTS"))}</p><h2>${escapeHTML(translate("admin.photographers", "Photographers"))}</h2>
      ${data.photographers.length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("admin.photographer", "PHOTOGRAPHER"))}</th><th>${escapeHTML(translate("finance.status", "STATUS"))}</th><th>${escapeHTML(translate("admin.connect", "CONNECT"))}</th><th>${escapeHTML(translate("admin.action", "ACTION"))}</th></tr></thead><tbody>${data.photographers.map((person) => `<tr><td>${escapeHTML(person.displayName)}<br>${escapeHTML(person.email)}</td><td>${escapeHTML(translate(`status.${person.status}`, person.status))}</td><td>${person.stripeOnboardingComplete ? escapeHTML(translate("admin.ready", "Ready")) : escapeHTML(translate("admin.notConnected", "Not connected"))}</td><td>${person.status !== "approved" ? `<button data-review="${person.id}" data-status="approved">${escapeHTML(translate("admin.approve", "Approve"))}</button>` : ""}${person.status !== "rejected" ? `<button data-review="${person.id}" data-status="suspended">${escapeHTML(translate("admin.suspend", "Suspend"))}</button>` : ""}${person.status !== "approved" ? `<button data-review="${person.id}" data-status="rejected">${escapeHTML(translate("admin.reject", "Reject"))}</button>` : `<button data-review="${person.id}" data-status="approved">${escapeHTML(translate("admin.reactivate", "Reactivate"))}</button>`}</td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("admin.noApplications", "No photographer applications yet."))}</div>`}
    </section>
    <section class="workspace-card workspace-section-spaced"><p class="eyebrow">${escapeHTML(translate("admin.allActivity", "ALL ACTIVITY"))}</p><h2>${escapeHTML(translate("admin.recentSessions", "Recent sessions"))}</h2>
      ${data.sessions.length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("admin.session", "SESSION"))}</th><th>${escapeHTML(translate("admin.photographer", "PHOTOGRAPHER"))}</th><th>${escapeHTML(translate("admin.statusDeadline", "STATUS / DEADLINE"))}</th><th>${escapeHTML(translate("session.photoCount", "PHOTOS"))}</th><th>${escapeHTML(translate("session.sales", "SALES"))}</th></tr></thead><tbody>${data.sessions.map((session) => `<tr><td>${escapeHTML(session.title)}<br>${escapeHTML(session.location)}<br>${escapeHTML(translate("session.closes", "Gallery closes"))} ${new Date(session.expiresAt).toLocaleDateString(language === "es" ? "es-ES" : "en-GB")}</td><td>${escapeHTML(session.photographer)}</td><td>${escapeHTML(translate(`status.${session.status}`, session.status))}<br>${escapeHTML(translate("session.publishBy", "Upload by"))} ${new Date(session.publishDeadline).toLocaleString(language === "es" ? "es-ES" : "en-GB")}</td><td>${session.photoCount}</td><td>${priceText(session.salesCents)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("admin.noSessions", "No sessions yet."))}</div>`}
    </section>
    <section class="workspace-card workspace-section-spaced"><p class="eyebrow">${escapeHTML(translate("admin.paymentRecords", "PAYMENT RECORDS"))}</p><h2>${escapeHTML(translate("admin.orders", "Orders"))}</h2>
      ${data.orders.length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("finance.sessionDate", "SESSION / DATE"))}</th><th>${escapeHTML(translate("admin.photographer", "PHOTOGRAPHER"))}</th><th>${escapeHTML(translate("finance.status", "STATUS"))}</th><th>${escapeHTML(translate("finance.gross", "GROSS"))}</th><th>${escapeHTML(translate("finance.commissionShort", "COMMISSION"))}</th><th>${escapeHTML(translate("admin.refund", "REFUND"))}</th></tr></thead><tbody>${data.orders.map((order) => `<tr><td>${escapeHTML(order.sessionTitle)}<br>${new Date(order.createdAt).toLocaleDateString(language === "es" ? "es-ES" : "en-GB")}</td><td>${escapeHTML(order.photographer)}</td><td>${escapeHTML(translate(`status.${order.status}`, order.status))}</td><td>${priceText(order.totalCents)}</td><td>${priceText(order.commissionCents)}</td><td>${order.status === "paid" ? `<button data-refund="${order.id}">${escapeHTML(translate("admin.refundOrder", "Refund order"))}</button>` : "—"}</td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("admin.noOrders", "No orders recorded. Stripe is not connected."))}</div>`}
    </section>`;
  workspace.insertAdjacentHTML("beforeend", `
    <section class="workspace-card workspace-section-spaced"><p class="eyebrow">${escapeHTML(translate("admin.controls", "PLATFORM CONTROLS"))}</p><h2>${escapeHTML(translate("settings.title", "Settings & retention"))}</h2>
      <form class="settings-grid" id="settings-form">
        <label>${escapeHTML(translate("settings.galleryDays", "Gallery visibility (days)"))}<input name="galleryRetentionDays" type="number" min="1" max="3650" value="${escapeHTML(data.settings.gallery_retention_days)}" required></label>
        <label>${escapeHTML(translate("settings.graceDays", "Deletion grace after gallery closes (days)"))}<input name="photoDeletionGraceDays" type="number" min="1" max="3650" value="${escapeHTML(data.settings.photo_deletion_grace_days)}" required></label>
        <label>${escapeHTML(translate("settings.supportEmail", "Support email"))}<input name="supportEmail" type="email" value="${escapeHTML(data.settings.support_email)}" placeholder="${escapeHTML(translate("settings.emailPlaceholder", "support@example.com"))}"></label>
        <label>${escapeHTML(translate("settings.defaultLanguage", "Default language"))}<select name="defaultLanguage"><option value="en" ${data.settings.default_language === "en" ? "selected" : ""}>${escapeHTML(translate("settings.english", "English"))}</option><option value="es" ${data.settings.default_language === "es" ? "selected" : ""}>${escapeHTML(translate("settings.spanish", "Spanish"))}</option></select></label>
        <button class="button button-dark" type="submit">${escapeHTML(translate("settings.save", "Save settings"))}</button><span class="small-note">${escapeHTML(data.emailConfigured ? translate("admin.emailConfigured", "Password recovery email provider configured.") : translate("admin.emailNeedsSetup", "Password recovery email requires Resend credentials and a verified sender."))}</span>
        <p class="dialog-message" id="settings-message" role="status"></p>
      </form>
    </section>
    <section class="workspace-card workspace-section-spaced"><p class="eyebrow">${escapeHTML(translate("admin.retentionQueue", "RETENTION QUEUE"))}</p><h2>${escapeHTML(translate("settings.queue", "Photograph deletion"))}</h2>
      <p>${escapeHTML(translate("admin.retentionHelp", "Expired or archived photos remain stored through the configured grace period. Deletion is never automatic; an administrator must review and confirm it."))}</p>
      ${data.sessions.filter((session) => session.photoCount > 0).length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("admin.session", "SESSION"))}</th><th>${escapeHTML(translate("finance.status", "STATUS"))}</th><th>${escapeHTML(translate("admin.deleteAfter", "DELETE AFTER"))}</th><th>${escapeHTML(translate("session.photoCount", "PHOTOS"))}</th><th>${escapeHTML(translate("admin.action", "ACTION"))}</th></tr></thead><tbody>${data.sessions.filter((session) => session.photoCount > 0).map((session) => {
        const eligible = ["expired", "archived"].includes(session.status) && new Date(session.deleteAfter) <= new Date();
        return `<tr><td>${escapeHTML(session.title)}<br>${escapeHTML(session.photographer)}</td><td>${escapeHTML(translate(`status.${session.status}`, session.status))}</td><td>${new Date(session.deleteAfter).toLocaleString(language === "es" ? "es-ES" : "en-GB")}</td><td>${session.photoCount}</td><td>${eligible ? `<button data-purge="${session.id}">${escapeHTML(translate("settings.delete", "Delete stored photographs"))}</button>` : escapeHTML(translate("settings.retained", "Retained"))}</td></tr>`;
      }).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("admin.noDeletionQueue", "No stored photographs are currently in the deletion queue."))}</div>`}
    </section>
    <section class="workspace-card workspace-section-spaced"><p class="eyebrow">${escapeHTML(translate("admin.auditTrail", "AUDIT TRAIL"))}</p><h2>${escapeHTML(translate("admin.recentActivity", "Recent platform activity"))}</h2>
      ${data.activity.length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("admin.when", "WHEN"))}</th><th>${escapeHTML(translate("admin.actor", "ACTOR"))}</th><th>${escapeHTML(translate("admin.action", "ACTION"))}</th><th>${escapeHTML(translate("admin.target", "TARGET"))}</th></tr></thead><tbody>${data.activity.map((item) => `<tr><td>${new Date(item.createdAt).toLocaleString(language === "es" ? "es-ES" : "en-GB")}</td><td>${escapeHTML(item.actor || translate("admin.system", "System"))}</td><td>${escapeHTML(item.action)}</td><td>${escapeHTML(item.targetType)} ${escapeHTML(item.targetId || "")}</td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("admin.noActivity", "No activity recorded yet."))}</div>`}
    </section>`);
  bindWorkspace();
}

function bindWorkspace() {
  workspace.querySelectorAll("[data-logout]").forEach((button) => button.addEventListener("click", logout));
  workspace.querySelectorAll("[data-finance]").forEach((button) => button.addEventListener("click", showFinance));
  workspace.querySelectorAll("[data-review]").forEach((button) => button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api(`/api/admin/photographers/${button.dataset.review}`, {
        method: "PATCH", body: JSON.stringify({ status: button.dataset.status }),
      });
      await renderAdmin();
    } catch (error) {
      button.disabled = false;
      button.insertAdjacentText("afterend", ` ${error.message}`);
    }
  }));
  workspace.querySelectorAll("[data-refund]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Request a full refund through Stripe? Payment access is revoked after Stripe confirms the refund.")) return;
    button.disabled = true;
    try {
      await api(`/api/admin/orders/${button.dataset.refund}/refund`, { method: "POST" });
      await renderAdmin();
    } catch (error) {
      alert(error.message);
      button.disabled = false;
    }
  }));
  workspace.querySelector("#settings-form")?.addEventListener("submit", saveSettings);
  workspace.querySelectorAll("[data-purge]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Permanently delete the original and preview files for this expired session? Order and payment records will remain.")) return;
    button.disabled = true;
    try {
      const { deletedPhotos } = await api(`/api/admin/sessions/${button.dataset.purge}/purge`, { method: "POST" });
      alert(`${deletedPhotos} photograph file set(s) deleted.`);
      await renderAdmin();
    } catch (error) {
      alert(error.message);
      button.disabled = false;
    }
  }));
  workspace.querySelector("[data-connect]")?.addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    try {
      const { url } = await api("/api/photographer/connect", { method: "POST" });
      window.location.assign(url);
    } catch (error) {
      alert(error.message);
      event.currentTarget.disabled = false;
    }
  });
  workspace.querySelector("#session-form")?.addEventListener("submit", createSession);
  workspace.querySelector("#profile-form")?.addEventListener("submit", saveProfile);
  workspace.querySelector("#avatar-input")?.addEventListener("change", uploadAvatar);
  workspace.querySelector(".profile-avatar")?.addEventListener("error", (event) => { event.currentTarget.hidden = true; });
  workspace.querySelector("#session-search")?.addEventListener("submit", (event) => {
    event.preventDefault();
    renderPhotographer(new FormData(event.currentTarget).get("q").trim());
  });
  workspace.querySelectorAll("[data-edit-session]").forEach((button) => button.addEventListener("click", async () => {
    const title = prompt("Session name", button.dataset.title);
    if (title === null) return;
    const location = prompt("Location", button.dataset.location);
    if (location === null) return;
    try {
      await api(`/api/photographer/sessions/${button.dataset.editSession}`, {
        method: "PATCH", body: JSON.stringify({ title, location }),
      });
      await renderPhotographer();
    } catch (error) {
      alert(error.message);
    }
  }));
  workspace.querySelectorAll("[data-upload]").forEach((input) => input.addEventListener("change", uploadFiles));
  workspace.querySelectorAll("[data-publish]").forEach((button) => button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api(`/api/photographer/sessions/${button.dataset.publish}/publish`, { method: "POST" });
      await renderPhotographer();
    } catch (error) {
      alert(error.message);
      button.disabled = false;
    }
  }));
  workspace.querySelectorAll("[data-archive]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Archive this session? Its private gallery will no longer be accessible.")) return;
    await api(`/api/photographer/sessions/${button.dataset.archive}/archive`, { method: "POST" });
    await renderPhotographer();
  }));
}

async function saveSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = form.querySelector("#settings-message");
  const data = Object.fromEntries(new FormData(form));
  try {
    await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify(data) });
    const config = await api("/api/config");
    supportEmail = config.supportEmail;
    await setLanguage(data.defaultLanguage);
  } catch (error) {
    message.textContent = error.message;
  }
}

async function saveProfile(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = form.querySelector("#profile-message");
  try {
    await api("/api/photographer/profile", { method: "PATCH", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    const { user } = await api("/api/me");
    currentUser = user;
    await renderPhotographer();
  } catch (error) {
    message.textContent = error.message;
  }
}

async function uploadAvatar(event) {
  const input = event.currentTarget;
  const file = input.files[0];
  if (!file) return;
  if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    alert("Choose a JPEG or PNG image up to 5 MB.");
    input.value = "";
    return;
  }
  const button = document.createElement("span");
  button.className = "small-note";
  button.textContent = "Uploading profile photo…";
  input.parentElement.after(button);
  try {
    await api("/api/photographer/profile/photo", {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: file,
    });
    await renderPhotographer();
  } catch (error) {
    button.textContent = error.message;
  }
}

async function createSession(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const errorNode = form.querySelector("#session-error");
  const payload = Object.fromEntries(new FormData(form));
  try {
    const result = await api("/api/photographer/sessions", { method: "POST", body: JSON.stringify(payload) });
    const codePanel = workspace.querySelector("#code-once");
    codePanel.innerHTML = `<section class="workspace-card workspace-code-once"><p class="eyebrow">${escapeHTML(translate("session.saveCode", "SAVE THIS CODE — SHOWN ONCE"))}</p><h2>${escapeHTML(result.session.title)}</h2><div class="code-reveal">${escapeHTML(result.accessCode)}<small>${escapeHTML(translate("session.shareCode", "Share this code with your customer. They can enter it at STREETFRAME to open their private gallery."))}</small></div></section>`;
    await renderPhotographer();
    const refreshedPanel = workspace.querySelector("#code-once");
    if (refreshedPanel) refreshedPanel.innerHTML = codePanel.innerHTML;
  } catch (error) {
    errorNode.textContent = error.message;
  }
}

async function uploadFiles(event) {
  const input = event.currentTarget;
  const files = [...input.files];
  const sessionId = input.dataset.upload;
  const status = workspace.querySelector(`#upload-${CSS.escape(sessionId)}`);
  if (!files.length) return;
  const valid = files.filter((file) => file.type === "image/jpeg" && file.size <= 20 * 1024 * 1024);
  if (valid.length !== files.length) {
    status.textContent = "Only JPEG files up to 20 MB are accepted.";
    input.value = "";
    return;
  }
  for (let index = 0; index < valid.length; index += 1) {
    status.textContent = `Uploading ${index + 1} of ${valid.length}…`;
    try {
      await new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", `/api/photographer/sessions/${sessionId}/photos`);
        request.setRequestHeader("Content-Type", "image/jpeg");
        request.setRequestHeader("X-File-Name", encodeURIComponent(valid[index].name));
        request.upload.onprogress = (progress) => {
          if (progress.lengthComputable) status.textContent = `Uploading ${index + 1} of ${valid.length} · ${Math.round(progress.loaded / progress.total * 100)}%`;
        };
        request.onload = () => {
          const result = JSON.parse(request.responseText || "{}");
          request.status >= 200 && request.status < 300 ? resolve(result) : reject(new Error(result.error || "Upload failed."));
        };
        request.onerror = () => reject(new Error("Network error. Retry this upload."));
        request.send(valid[index]);
      });
    } catch (error) {
      status.textContent = `${valid[index].name}: ${error.message} — choose the file again to retry.`;
      input.value = "";
      return;
    }
  }
  status.textContent = `${valid.length} photograph${valid.length === 1 ? "" : "s"} uploaded.`;
  await renderPhotographer();
}

function showFinance() {
  const panel = workspace.querySelector("#finance-panel");
  if (!panel) return;
  const { summary, history } = financeData;
  panel.innerHTML = `
    <section class="workspace-card workspace-section-spaced">
      <p class="eyebrow">${escapeHTML(translate("finance.eyebrow", "FINANCIAL HISTORY · VERIFIED PAYMENTS ONLY"))}</p><h2>${escapeHTML(translate("finance.title", "Your earnings"))}</h2>
      <div class="stats-row workspace-stat-spaced">
        <div class="stat-box"><span>${escapeHTML(translate("finance.totalSales", "TOTAL SALES"))}</span><strong>${priceText(summary.salesCents)}</strong></div>
        <div class="stat-box"><span>${escapeHTML(translate("finance.commission", "STREETFRAME COMMISSION (10%)"))}</span><strong>${priceText(summary.commissionCents)}</strong></div>
        <div class="stat-box"><span>${escapeHTML(translate("finance.share", "YOUR SHARE BEFORE PROCESSING FEES"))}</span><strong>${priceText(summary.earningsCents)}</strong></div>
      </div>
      <p class="workspace-note">${escapeHTML(translate("finance.reconciliationNote", "Payout balances and completed payouts are not yet reconciled with Stripe. The earnings shown include only webhook-verified successful payments."))}</p>
      ${history.length ? `<table class="admin-table"><thead><tr><th>${escapeHTML(translate("finance.sessionDate", "SESSION / DATE"))}</th><th>${escapeHTML(translate("finance.status", "STATUS"))}</th><th>${escapeHTML(translate("finance.gross", "GROSS"))}</th><th>${escapeHTML(translate("finance.commissionShort", "COMMISSION"))}</th><th>${escapeHTML(translate("finance.yourShare", "YOUR SHARE"))}</th></tr></thead><tbody>${history.map((item) => `<tr><td>${escapeHTML(item.sessionTitle)}<br>${new Date(item.createdAt).toLocaleDateString(language === "es" ? "es-ES" : "en-GB")}</td><td>${escapeHTML(translate(`status.${item.status}`, item.status))}</td><td>${priceText(item.totalCents)}</td><td>${priceText(item.commissionCents)}</td><td>${priceText(item.photographerCents)}</td></tr>`).join("")}</tbody></table>` : `<div class="empty-state">${escapeHTML(translate("finance.empty", "No sales recorded yet."))}</div>`}
    </section>`;
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function logout() {
  await api("/api/auth/logout", { method: "POST" });
  document.querySelector("main").hidden = false;
  document.querySelector(".site-footer").hidden = false;
  await loadDashboard();
}

function renderLegal(kind) {
  activeLegalKind = kind;
  const legal = {
    privacy: ["Privacy notice", "Draft for review before launch", "STREETFRAME processes the information needed to operate photographer accounts, private session galleries, orders and customer support. Customer access uses a private session code; customers do not need to register. Account and transaction information is retained only as needed for service, legal obligations and dispute handling. Photographs are stored privately and are not indexed by search engines. Contact the platform operator to request access, correction or deletion, subject to applicable retention obligations. The final controller identity, legal basis, retention periods, processor list, international transfer details and rights contact must be supplied and reviewed by EU privacy counsel before launch."],
    terms: ["Terms of service", "Draft for review before launch", "STREETFRAME connects customers with independent photographers. Photographers remain responsible for their work, permissions and applicable local requirements. Customers may purchase only the displayed packages: 1 photograph for €5, 3 for €10, 10 for €30, or the complete session for €50. Purchased originals are provided for personal use unless a separate licence is agreed. Refund, cancellation, statutory withdrawal, tax, photographer status and platform liability terms require review for the countries in which the platform will operate. This draft is not legal advice and does not claim certification or regulatory compliance."],
    contact: ["Get in touch", "Customer and photographer support", "For help with a session code, gallery, photographer application or order, contact the STREETFRAME platform operator. Add a monitored support email address and response-hours policy in the production configuration before launch. Do not send payment-card details by email."],
  };
  const [title, subtitle, text] = legal[kind] || legal.privacy;
  const supportLink = kind === "contact" && supportEmail
    ? `<p><a href="mailto:${encodeURIComponent(supportEmail)}">${escapeHTML(supportEmail)}</a></p>`
    : "";
  document.querySelector("#legal-panel").innerHTML = `<div class="legal-copy"><p class="eyebrow">${escapeHTML(subtitle.toUpperCase())}</p><h2>${escapeHTML(title)}</h2><p class="legal-draft">DRAFT — REQUIRES PROFESSIONAL REVIEW BEFORE PRODUCTION</p><p>${escapeHTML(text)}</p>${supportLink}</div>`;
  legalDialog.showModal();
}

function openGallery() {
  galleryPanel.innerHTML = `
    <p class="eyebrow">${escapeHTML(translate("gallery.eyebrow", "YOUR CITY MOMENT, WAITING"))}</p><h2>${escapeHTML(translate("gallery.title", "Enter your code."))}</h2>
    <p class="dialog-lede">${escapeHTML(translate("gallery.lede", "Your photographer gave you a private access code. Enter it here to see your gallery."))}</p>
    <form class="form-stack" id="gallery-code-form"><label>${escapeHTML(translate("gallery.codeLabel", "Session code"))}<input name="code" autocomplete="off" placeholder="${escapeHTML(translate("gallery.codePlaceholder", "SF-XXXXXXXXXXXX"))}" required></label><p class="dialog-message" id="gallery-error" role="status"></p><button class="button button-dark" type="submit">${escapeHTML(translate("gallery.open", "Open my gallery"))} <span>↗</span></button></form>`;
  if (!codeDialog.open) codeDialog.showModal();
  galleryPanel.querySelector("[name=code]").focus();
}

async function loadGallery() {
  const { gallery } = await api("/api/gallery");
  galleryData = gallery;
  selectedPackage = null;
  renderGallery();
}

function renderGallery(message = "") {
  const photos = galleryData.photos;
  const selectedPhotoIds = new Set([...galleryPanel.querySelectorAll(".photo-tile input:checked")].map((input) => input.value));
  const availablePacks = [
    { id: "single", label: translate("gallery.single", "1 photograph"), amount: "€5", count: 1 },
    { id: "three", label: translate("gallery.three", "3 photographs"), amount: "€10", count: 3 },
    { id: "ten", label: translate("gallery.ten", "10 photographs"), amount: "€30", count: 10 },
    { id: "complete", label: translate("gallery.complete", "Complete session · ~40"), amount: "€50", count: null },
  ];
  galleryPanel.innerHTML = `
    <div class="gallery-heading"><div><p class="eyebrow">${escapeHTML(translate("gallery.privateEyebrow", "A PRIVATE STREETFRAME GALLERY"))}</p><h2>${escapeHTML(galleryData.title)}</h2><p>${escapeHTML(galleryData.photographer)}${galleryData.location ? ` · ${escapeHTML(galleryData.location)}` : ""} · ${photos.length} ${language === "es" ? "fotografías" : "photographs"}</p></div><span class="status-pill">${escapeHTML(translate("gallery.private", "PRIVATE"))}</span></div>
    ${photos.length ? `<div class="photo-grid">${photos.map((photo) => `<article class="photo-tile"><img src="${photo.previewUrl}" alt="${escapeHTML(translate("gallery.previewAlt", "Watermarked preview photograph"))}" loading="lazy"><label aria-label="${escapeHTML(translate("gallery.select", "Select"))} ${escapeHTML(photo.name)}"><input type="checkbox" value="${photo.id}" aria-label="${escapeHTML(translate("gallery.select", "Select photograph"))}"></label><div class="download-slot"></div></article>`).join("")}</div>` : `<div class="empty-state">${escapeHTML(translate("gallery.preparing", "Your photographer is preparing this private gallery. It should be ready within 12 hours."))}</div>`}
    <div class="purchase-area">
      <div><h3>${escapeHTML(translate("gallery.choose", "Choose a package"))}</h3><div class="package-choice">${availablePacks.map((pack) => `<button type="button" data-package="${pack.id}" aria-pressed="${selectedPackage === pack.id}" ${pack.count && photos.length < pack.count ? "disabled" : ""}>${escapeHTML(pack.label)} · ${pack.amount}</button>`).join("")}</div><p class="dialog-message" id="selection-message">${escapeHTML(message || (photos.length ? translate("gallery.selectExact", "Select the exact number of photographs included in your package.") : ""))}</p></div>
      <div class="checkout-box"><input type="email" id="customer-email" autocomplete="email" placeholder="${escapeHTML(translate("gallery.receiptEmail", "Email for your receipt (optional)"))}"><button type="button" class="button button-dark" id="checkout-button" disabled>${escapeHTML(checkoutEnabled ? translate("gallery.checkout", "Continue to secure checkout") : translate("gallery.checkoutDisabled", "Checkout not configured"))} <span>↗</span></button><small>${escapeHTML(checkoutEnabled ? translate("gallery.secureNote", "Secure payment by Stripe. Originals unlock only after payment confirmation.") : translate("gallery.unavailableNote", "Online checkout will be enabled once STREETFRAME connects its Stripe account. No payment or download is simulated."))}</small></div>
    </div>`;
  galleryPanel.querySelectorAll("[data-package]").forEach((button) => button.addEventListener("click", () => {
    selectedPackage = button.dataset.package;
    galleryPanel.querySelectorAll("[data-package]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    if (selectedPackage === "complete") {
      galleryPanel.querySelectorAll(".photo-tile input").forEach((input) => { input.checked = true; });
    } else {
      galleryPanel.querySelectorAll(".photo-tile input").forEach((input) => { input.checked = false; });
    }
    updateSelection();
  }));
  galleryPanel.querySelectorAll(".photo-tile input").forEach((input) => input.addEventListener("change", updateSelection));
  galleryPanel.querySelectorAll(".photo-tile input").forEach((input) => { input.checked = selectedPhotoIds.has(input.value); });
  galleryPanel.querySelector("#checkout-button").addEventListener("click", checkout);
  updateSelection();
  if (!codeDialog.open) codeDialog.showModal();
}

function updateSelection() {
  const selected = galleryPanel.querySelectorAll(".photo-tile input:checked").length;
  const pack = {
    single: { count: 1, amount: "€5" },
    three: { count: 3, amount: "€10" },
    ten: { count: 10, amount: "€30" },
    complete: { count: galleryData.photos.length, amount: "€50" },
  }[selectedPackage];
  const valid = pack && selected === pack.count && pack.count > 0;
  const message = galleryPanel.querySelector("#selection-message");
  message.textContent = selectedPackage
    ? (valid ? translate("gallery.selectionValid", "{count} selected · {price}").replace("{count}", String(selected)).replace("{price}", pack.amount)
      : translate("gallery.selectionInvalid", "{count} selected · choose exactly {needed} photographs").replace("{count}", String(selected)).replace("{needed}", String(pack.count)))
    : translate("gallery.selectionPrompt", "Select a package, then choose your photographs.");
  galleryPanel.querySelector("#checkout-button").disabled = !checkoutEnabled || !valid;
}

async function checkout() {
  const photoIds = [...galleryPanel.querySelectorAll(".photo-tile input:checked")].map((input) => input.value);
  const button = galleryPanel.querySelector("#checkout-button");
  button.disabled = true;
  try {
    const { url } = await api("/api/checkout", {
      method: "POST",
      body: JSON.stringify({ packageId: selectedPackage, photoIds, email: galleryPanel.querySelector("#customer-email").value }),
    });
    if (!url || !url.startsWith("https://checkout.stripe.com/")) throw new Error("The payment provider returned an unexpected checkout link.");
    window.location.assign(url);
  } catch (error) {
    galleryPanel.querySelector("#selection-message").textContent = error.message;
    updateSelection();
  }
}

async function checkPaymentReturn() {
  const query = new URLSearchParams(location.search);
  if (query.get("payment") !== "success" || !/^[0-9a-f-]{36}$/i.test(query.get("order") || "")) return;
  const orderId = query.get("order");
  const check = async () => {
    try {
      const { status } = await api(`/api/checkout/${orderId}/status`);
      if (status === "paid") {
        await loadGallery();
        const { photoIds } = await api(`/api/checkout/${orderId}/items`);
        const notice = document.createElement("p");
        notice.className = "workspace-note";
        notice.textContent = translate("gallery.paidDownload", "Payment confirmed. Your purchased original photographs are ready to download below.");
        galleryPanel.querySelector(".gallery-heading").after(notice);
        for (const id of photoIds) {
          const photo = galleryPanel.querySelector(`.photo-tile input[value="${CSS.escape(id)}"]`);
          const slot = photo?.closest(".photo-tile").querySelector(".download-slot");
          if (slot) slot.innerHTML = `<a class="download-link" href="/api/photos/${id}/download">Download original ↧</a>`;
        }
        return true;
      }
      if (status === "failed" || status === "refunded" || status === "disputed") {
        galleryPanel.querySelector(".dialog-lede").textContent = translate("gallery.paymentUnavailable", "Payment status: {status}. Your originals are not available.").replace("{status}", translate(`payment.${status}`, status));
        return true;
      }
    } catch {
      return true;
    }
    return false;
  };
  let attempts = 0;
  const poll = async () => {
    attempts += 1;
    if (await check() || attempts >= 10) return;
    setTimeout(poll, 2500);
  };
  openGallery();
  galleryPanel.innerHTML = `<p class="eyebrow">${escapeHTML(translate("gallery.paymentStatus", "PAYMENT STATUS"))}</p><h2>${escapeHTML(translate("gallery.checking", "Checking your payment."))}</h2><p class="dialog-lede">${escapeHTML(translate("gallery.checkingLede", "Your photographs unlock only after Stripe confirms payment to STREETFRAME."))}</p>`;
  poll();
}

document.querySelectorAll("[data-open-auth]").forEach((button) => button.addEventListener("click", () => showAuth(button.dataset.openAuth)));
document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
document.querySelectorAll("[data-switch-auth]").forEach((button) => button.addEventListener("click", () => showAuth(button.dataset.switchAuth)));
document.querySelectorAll('a[href="#privacy"],a[href="#terms"],a[href="#contact"]').forEach((link) => link.addEventListener("click", (event) => {
  event.preventDefault();
  renderLegal(link.hash.slice(1));
}));
document.querySelector(".menu-button").addEventListener("click", (event) => {
  const header = event.currentTarget.closest(".site-header");
  const expanded = event.currentTarget.getAttribute("aria-expanded") === "true";
  event.currentTarget.setAttribute("aria-expanded", String(!expanded));
  header.classList.toggle("menu-open", !expanded);
});
document.querySelectorAll("#language-select,#language-select-mobile").forEach((select) => select.addEventListener("change", async (event) => {
  try {
    await setLanguage(event.currentTarget.value);
  } catch (error) {
    console.error("STREETFRAME language unavailable:", error.message);
  }
}));
document.querySelector("#code-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = new FormData(event.currentTarget).get("code");
  const message = document.querySelector("#code-error");
  message.textContent = "";
  try {
    await api("/api/gallery/access", { method: "POST", body: JSON.stringify({ code }) });
    await loadGallery();
  } catch (error) {
    message.textContent = error.message;
  }
});
authPanel.addEventListener("click", (event) => {
  const button = event.target.closest("[data-switch-auth]");
  if (button) showAuth(button.dataset.switchAuth);
  if (event.target.closest("[data-forgot-password]")) showPasswordResetRequest();
});
authPanel.addEventListener("submit", async (event) => {
  const formId = event.target.id;
  if (!["auth-form", "reset-request-form", "reset-confirm-form"].includes(formId)) return;
  event.preventDefault();
  const form = event.target;
  if (formId === "reset-request-form") {
    const message = form.querySelector("#reset-message");
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      const result = await api("/api/auth/password-reset", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      message.textContent = result.message;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
    return;
  }
  if (formId === "reset-confirm-form") {
    const message = form.querySelector("#reset-message");
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    try {
      await api("/api/auth/password-reset/confirm", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      history.replaceState(null, "", location.pathname);
      showAuth("login");
      authPanel.querySelector(".dialog-lede").textContent = "Your password was changed. Log in using your new password.";
    } catch (error) {
      message.textContent = error.message;
      submit.disabled = false;
    }
    return;
  }
  const mode = form.querySelector("[name=displayName]") ? "register" : "login";
  const payload = Object.fromEntries(new FormData(form));
  const message = form.querySelector("#auth-error");
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  message.textContent = "";
  try {
    await api(mode === "register" ? "/api/auth/register" : "/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
    authDialog.close();
    document.querySelector("main").hidden = false;
    document.querySelector(".site-footer").hidden = false;
    await loadDashboard();
  } catch (error) {
    message.textContent = error.message;
    submit.disabled = false;
  }
});
galleryPanel.addEventListener("submit", async (event) => {
  if (event.target.id !== "gallery-code-form") return;
  event.preventDefault();
  const form = event.target;
  const message = form.querySelector("#gallery-error");
  try {
    await api("/api/gallery/access", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    await loadGallery();
  } catch (error) {
    message.textContent = error.message;
  }
});
async function init() {
  try {
    const config = await api("/api/config");
    checkoutEnabled = config.stripeEnabled;
    supportEmail = config.supportEmail;
    await setLanguage(localStorage.getItem("streetframe-language") || config.defaultLanguage || "en");
    const resetToken = new URLSearchParams(location.search).get("reset");
    if (resetToken) {
      showPasswordResetConfirm(resetToken);
      return;
    }
    await loadDashboard();
    if (currentUser) return;
    await checkPaymentReturn();
  } catch (error) {
    console.error("STREETFRAME could not load:", error.message);
  }
}
init();
