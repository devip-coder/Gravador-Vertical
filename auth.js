// Login e cadastro com Supabase. O gravador (app.js) só é carregado depois que a pessoa entra.
const SUPABASE_LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm'; // versão fixa: não muda sem você saber
const MIN_PASSWORD = 8;

const $ = (sel) => document.querySelector(sel);
const ui = {
  screen: $('#authScreen'),
  form: $('#authForm'),
  title: $('#authTitle'),
  sub: $('#authSub'),
  nameField: $('#nameField'),
  name: $('#authName'),
  emailField: $('#emailField'),
  email: $('#authEmail'),
  passField: $('#passField'),
  passHint: $('#passHint'),
  password: $('#authPassword'),
  forgotBtn: $('#forgotBtn'),
  msg: $('#authMsg'),
  submit: $('#authSubmit'),
  switchBox: $('#authSwitch'),
  switchText: $('#switchText'),
  switchBtn: $('#switchBtn'),
  userBox: $('#userBox'),
  userName: $('#userName'),
  logoutBtn: $('#logoutBtn'),
  deleteBtn: $('#deleteBtn'),
  privacyNote: $('#privacyNote'),
};
const appParts = document.querySelectorAll('.topbar, .workspace, .controls');

const VIEWS = {
  loading: { title: 'Gravador Vertical', sub: 'Carregando…' },
  fatal: { title: 'Não foi possível abrir', submit: 'Tentar de novo' },
  login: {
    title: 'Entrar', sub: 'Entre na sua conta para usar o gravador.',
    fields: ['email', 'pass'], passAuto: 'current-password', submit: 'Entrar', forgot: true,
    switchText: 'Não tem conta?', switchLabel: 'Criar conta', switchTo: 'signup',
  },
  signup: {
    title: 'Criar conta', sub: 'Leva menos de um minuto.',
    fields: ['name', 'email', 'pass'], passAuto: 'new-password', passHint: `(mínimo ${MIN_PASSWORD} caracteres)`,
    submit: 'Criar conta', switchText: 'Já tem conta?', switchLabel: 'Entrar', switchTo: 'login',
  },
  forgot: {
    title: 'Recuperar senha', sub: 'Mandamos um link para o seu e-mail para você criar uma senha nova.',
    fields: ['email'], submit: 'Enviar link', switchText: '', switchLabel: 'Voltar para o login', switchTo: 'login',
  },
  reset: {
    title: 'Nova senha', sub: 'Escolha a nova senha da sua conta.',
    fields: ['pass'], passAuto: 'new-password', passHint: `(mínimo ${MIN_PASSWORD} caracteres)`, submit: 'Salvar senha',
  },
};

let supabase = null;
let view = 'loading';
let busy = false;
let appLoaded = false;
// Quem chega pelo link "esqueci minha senha" precisa criar a senha nova antes de entrar no app.
let recovering = /type=recovery/.test(location.hash);

// ---------- Telas ----------
function setView(name, { sub, message, info = false } = {}) {
  view = name;
  const v = VIEWS[name];
  const fields = v.fields || [];
  ui.screen.dataset.view = name;
  ui.title.textContent = v.title;
  ui.sub.textContent = sub ?? v.sub ?? '';
  ui.nameField.hidden = !fields.includes('name');
  ui.emailField.hidden = !fields.includes('email');
  ui.passField.hidden = !fields.includes('pass');
  ui.password.autocomplete = v.passAuto || 'current-password';
  ui.passHint.textContent = v.passHint || '';
  ui.password.value = '';
  ui.forgotBtn.hidden = !v.forgot;
  ui.submit.hidden = !v.submit;
  ui.submit.textContent = v.submit || '';
  ui.switchBox.hidden = !v.switchTo;
  ui.privacyNote.hidden = name !== 'signup';
  ui.switchText.textContent = v.switchText || '';
  ui.switchBtn.textContent = v.switchLabel || '';
  [ui.name, ui.email, ui.password].forEach((i) => i.removeAttribute('aria-invalid'));
  showMessage(message, info);
  const first = [ui.name, ui.email, ui.password].find((i) => !i.closest('label').hidden && !i.value);
  (first || (fields.length ? ui.password : null))?.focus();
}

function showMessage(text, info = false) {
  ui.msg.hidden = !text;
  ui.msg.textContent = text || '';
  ui.msg.classList.toggle('info', info);
}

function setBusy(on) {
  busy = on;
  ui.submit.disabled = on;
  ui.submit.textContent = on ? 'Aguarde…' : VIEWS[view].submit || '';
}

function lockApp(locked) {
  ui.screen.hidden = !locked;
  appParts.forEach((p) => { p.inert = locked; });
}

function showFatal(text) {
  lockApp(true);
  setView('fatal', { sub: text });
}

// ---------- Sessão ----------
function render(session) {
  if (session && !recovering) {
    const meta = session.user.user_metadata || {};
    ui.userName.textContent = meta.nome || session.user.email;
    ui.userName.title = session.user.email;
    ui.userBox.hidden = false;
    lockApp(false);
    if (!appLoaded) {
      appLoaded = true;
      import('./app.js');
    }
    return;
  }
  ui.userBox.hidden = true;
  lockApp(true);
  if (recovering) {
    if (session) setView('reset');
    else if (view !== 'reset') setView('login', { message: 'O link de recuperação expirou ou já foi usado. Peça outro em "Esqueci minha senha".' });
  } else if (view === 'loading') {
    setView('login');
  }
}

// ---------- Ações ----------
async function onSubmit(e) {
  e.preventDefault();
  if (view === 'fatal') {
    location.reload();
    return;
  }
  if (busy || !supabase) return;

  const name = ui.name.value.trim();
  const email = ui.email.value.trim();
  const password = ui.password.value;
  const fields = VIEWS[view].fields || [];
  const problem = validate(fields, { name, email, password });
  if (problem) {
    showMessage(problem.text);
    problem.input.setAttribute('aria-invalid', 'true');
    problem.input.focus();
    return;
  }

  showMessage('');
  setBusy(true);
  try {
    if (view === 'login') await login(email, password);
    else if (view === 'signup') await signup(name, email, password);
    else if (view === 'forgot') await sendReset(email);
    else if (view === 'reset') await saveNewPassword(password);
  } catch (err) {
    showMessage(translate(err));
  } finally {
    setBusy(false);
  }
}

function validate(fields, { name, email, password }) {
  if (fields.includes('name') && !name) return { input: ui.name, text: 'Digite seu nome.' };
  if (fields.includes('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { input: ui.email, text: 'Digite um e-mail válido.' };
  }
  if (fields.includes('pass')) {
    if (!password) return { input: ui.password, text: 'Digite a senha.' };
    const isNew = view === 'signup' || view === 'reset';
    if (isNew && password.length < MIN_PASSWORD) {
      return { input: ui.password, text: `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.` };
    }
  }
  return null;
}

async function login(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

async function signup(nome, email, password) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { nome }, emailRedirectTo: appUrl() },
  });
  if (error) throw error;
  // Com confirmação de e-mail ligada, um e-mail já cadastrado volta sem erro e sem sessão.
  // A mensagem é a mesma nos dois casos, para ninguém descobrir pelo app quem tem conta.
  if (!data.session) {
    setView('login', {
      message: `Se ${email} ainda não tiver conta, enviamos um link de confirmação para ele. Abra o link e depois entre aqui. Se já tiver conta, é só entrar (ou usar "Esqueci minha senha").`,
      info: true,
    });
  }
}

async function sendReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
  if (error) throw error;
  setView('login', {
    message: `Se existir uma conta com ${email}, você vai receber um link para criar uma senha nova.`,
    info: true,
  });
}

async function saveNewPassword(password) {
  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  recovering = false;
  history.replaceState(null, '', appUrl());
  const { data: { session } } = await supabase.auth.getSession();
  render(session || (data.user && { user: data.user }));
}

async function deleteAccount() {
  const ok = confirm('Excluir sua conta para sempre?\n\nSeu nome, e-mail e senha serão apagados do banco de dados e não dá para desfazer. Os vídeos e prints que já estão no seu computador não são afetados.');
  if (!ok) return;
  ui.deleteBtn.disabled = true;
  const { error } = await supabase.rpc('excluir_minha_conta');
  if (error) {
    ui.deleteBtn.disabled = false;
    alert('Não foi possível excluir a conta: ' + translate(error));
    return;
  }
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  location.reload();
}

async function logout() {
  ui.logoutBtn.disabled = true;
  await supabase.auth.signOut().catch(() => {});
  // Recarrega para fechar a captura de tela e começar limpo.
  location.reload();
}

function appUrl() {
  return location.origin + location.pathname;
}

function translate(err) {
  const code = err?.code || '';
  const msg = err?.message || '';
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) {
    return 'Confirme seu e-mail antes de entrar: abra o link que mandamos para a sua caixa de entrada.';
  }
  if (code === 'user_already_exists' || /already registered/i.test(msg)) return 'Já existe uma conta com esse e-mail. Tente entrar.';
  if (code === 'weak_password') return `Senha fraca: use pelo menos ${MIN_PASSWORD} caracteres, misturando letras e números.`;
  if (code === 'same_password') return 'A senha nova precisa ser diferente da antiga.';
  if (code === 'email_address_invalid') return 'Esse e-mail não é aceito. Use um endereço de e-mail real.';
  if (code === 'email_address_not_authorized' || /not authorized/i.test(msg)) {
    return 'Não conseguimos mandar o e-mail de confirmação para esse endereço. Avise quem cuida do app.';
  }
  if (code === 'signup_disabled') return 'Novos cadastros estão desativados.';
  if (/rate limit/i.test(code + msg) || err?.status === 429) return 'Muitas tentativas seguidas. Espere um pouco e tente de novo.';
  if (/invalid api key/i.test(msg)) return 'A chave do Supabase em config.js está errada.';
  if (/fetch|network/i.test(msg)) return 'Sem conexão com o servidor. Verifique sua internet.';
  return msg || 'Algo deu errado. Tente de novo.';
}

// ---------- Início ----------
ui.form.addEventListener('submit', onSubmit);
ui.forgotBtn.addEventListener('click', () => setView('forgot'));
ui.switchBtn.addEventListener('click', () => setView(VIEWS[view].switchTo));
ui.logoutBtn.addEventListener('click', logout);
ui.deleteBtn.addEventListener('click', deleteAccount);
[ui.name, ui.email, ui.password].forEach((i) => i.addEventListener('input', () => i.removeAttribute('aria-invalid')));

// Não deixa sair da conta no meio de uma gravação.
new MutationObserver(() => {
  const busyRecording = (document.body.dataset.state || 'idle') !== 'idle';
  ui.logoutBtn.disabled = busyRecording;
  ui.deleteBtn.disabled = busyRecording;
}).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });

async function start() {
  lockApp(true);
  setView('loading');
  // config.js não vai para o GitHub: cada um cria o seu a partir de config.example.js.
  let config = {};
  try {
    config = await import('./config.js');
  } catch {
    // sem config.js
  }
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = config;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || SUPABASE_URL.includes('SEU-PROJETO')) {
    showFatal('Falta configurar o Supabase: copie config.example.js para config.js e preencha com os dados do seu projeto.');
    return;
  }
  let createClient;
  try {
    ({ createClient } = await import(SUPABASE_LIB));
  } catch {
    showFatal('Sem conexão com a internet. O login precisa de internet para funcionar.');
    return;
  }
  supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') recovering = true;
    // Adia para fora do callback, como a biblioteca recomenda.
    setTimeout(() => render(session), 0);
  });
}

start();
