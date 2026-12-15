# Gravador Vertical

Gravador de tela que roda no navegador e já entrega tudo em **formato vertical 9:16 (1080×1920)**,
pronto para postar no **TikTok, Instagram Reels e YouTube Shorts**. Sem editar depois, sem cortar na mão.

## O que ele faz

- **Grava a tela em vídeo vertical (MP4)**, com o som do PC e/ou do microfone.
- **Tira prints (PNG) já em 9:16** enquanto você grava ou antes de gravar.
- **Dois modos de enquadramento:**
  - **Moldura 9:16**: escolha a parte da tela que vai para o vídeo arrastando uma moldura.
    Dá para mover a moldura durante a gravação, para acompanhar o que acontece na tela.
  - **Tela + desfoque**: a tela inteira vai no meio do vídeo, com um fundo desfocado em cima e embaixo.
- **Prévia ao vivo** de como o vídeo vai ficar, numa moldura de celular.
- Contagem regressiva, pausar/continuar, limite de tempo (15 s, 60 s, 3 min), 30 ou 60 fps e medidor do microfone.
- **Login com e-mail e senha** (Supabase): criar conta, entrar, sair e recuperar senha.
- Pode ser **instalado como app** (PWA) e aberto pelo menu Iniciar.

Tudo é processado no seu computador: o vídeo não é enviado para nenhum servidor.
Os arquivos vão direto para a pasta **Downloads**.

## Requisitos

- **Google Chrome** ou **Microsoft Edge** recente (usa APIs de captura de tela que outros navegadores não têm).
- [Node.js](https://nodejs.org) para o servidorzinho local.
- Um projeto no [Supabase](https://supabase.com) (o plano grátis basta) para o login.

## Como instalar

### 1. Baixe o projeto

```bash
git clone <url-deste-repositorio>
cd <pasta-do-repositorio>
```

### 2. Configure o Supabase

1. Crie um projeto no Supabase.
2. **SQL Editor**: rode o arquivo [`supabase/schema.sql`](supabase/schema.sql).
   Ele cria a tabela `profiles` (nome e e-mail de cada usuário), com regras para que cada pessoa só veja o próprio perfil.
3. Copie `config.example.js` para `config.js` e preencha com a URL do projeto e a chave **publishable**
   (ou **anon**), que ficam em **Project Settings → API Keys**.
   > Nunca use a chave `service_role` / `secret` no app. O `config.js` está no `.gitignore` e não vai para o GitHub.
4. **Authentication → URL Configuration**: coloque `http://127.0.0.1:5199/` em **Site URL** e em **Redirect URLs**
   (é para onde levam os links de confirmação de e-mail e de recuperação de senha).
5. **Envio de e-mails**: o envio que vem de graça no Supabase só manda e-mail para os membros da sua equipe.
   Para outras pessoas conseguirem se cadastrar, configure um SMTP próprio em
   **Authentication → Emails → SMTP Settings** (por exemplo [Brevo](https://www.brevo.com) ou [Resend](https://resend.com)),
   ou desligue **Confirm email** em **Authentication → Sign In / Providers → Email**.
6. **Authentication → Sign In / Providers → Email**: coloque **Minimum password length** em `8`
   (o app já exige 8, mas é o Supabase que garante).
7. Em [`privacidade.html`](privacidade.html), preencha o **contato** do responsável pela sua instalação.

### 3. Abra o app

- **Windows**: dê dois cliques em **`Abrir Gravador.bat`**.
- **Qualquer sistema**: rode `node server.js` e abra <http://127.0.0.1:5199/>.

O servidor só aceita conexões do próprio computador. Opcional: clique em **Instalar app**, no canto superior direito,
para abrir pelo menu Iniciar sem precisar do `.bat`.

## Como usar

1. Entre com sua conta (ou crie uma).
2. **Escolher tela** → escolha **Tela inteira** e marque **Compartilhar áudio do sistema** (senão o som do PC não vem).
3. Escolha o modo:
   - **Moldura 9:16**: arraste a moldura na prévia; cantos ou roda do mouse mudam o tamanho; duplo clique centraliza.
   - **Tela + desfoque**: a tela inteira no meio, com o fundo desfocado.
4. **Gravar** → contagem 3-2-1 → grava. **Pausar** e **Parar** quando quiser.
5. O vídeo (MP4) e os prints (PNG) vão para a pasta **Downloads**.

Atalhos (com o app em foco): **R** gravar/parar · **P** pausar · **S** print.

### Dicas

- Use fone de ouvido se gravar com microfone e som do PC juntos, para o microfone não captar o som das caixas.
- Se o navegador perguntar "permitir vários downloads", permita, senão os prints seguintes não são salvos.
- 30 fps basta para tutoriais; 60 fps fica melhor em jogos (arquivo maior).
- O login precisa de internet.

## Segurança e privacidade

- **Os vídeos, prints e o áudio nunca saem do computador.** Só nome, e-mail e senha vão para o Supabase.
- A senha é guardada pelo Supabase Auth só como hash; nem o dono do projeto consegue vê-la.
- **Cada pessoa só acessa os próprios dados**: a tabela `profiles` tem RLS, visitantes sem login não têm permissão
  nenhuma nela e quem está logado só lê o próprio perfil e só pode mudar o próprio nome.
- **Excluir conta**: botão no canto superior direito. Apaga a conta e o perfil na hora (direito de exclusão da LGPD).
- O app não revela se um e-mail já tem conta (mensagens iguais no cadastro e na recuperação de senha).
- Nenhuma chave vai para o repositório: `config.js` está no `.gitignore`. A chave publishable que fica nele é pública
  por natureza; nunca coloque a `service_role` / `secret` no app.
- O app tem Content Security Policy (só carrega scripts do próprio app e da biblioteca do Supabase, com versão fixa),
  e o servidor local só aceita conexões do próprio PC, não serve arquivos ocultos (`.git`, `.env`…) e
  não deixa o app ser aberto dentro de outro site.
- [Política de privacidade](privacidade.html) para mostrar a quem se cadastra.

Encontrou uma falha de segurança? Abra uma issue sem detalhes técnicos públicos e peça um contato privado.

## Licença

[MIT](LICENSE).

## Como funciona

| Arquivo | O que faz |
| --- | --- |
| `index.html`, `style.css` | Interface |
| `auth.js` | Login, cadastro e recuperação de senha com Supabase. Só carrega o gravador depois do login |
| `app.js` | Captura da tela (`getDisplayMedia`), áudio, gravação (`MediaRecorder`) e prints |
| `compositor.js` | Worker que monta cada quadro em 1080×1920 (moldura ou fundo desfocado) |
| `server.js` | Servidor local mínimo, só para `127.0.0.1` |
| `sw.js`, `manifest.webmanifest` | Permitem instalar como app (PWA) |
| `supabase/schema.sql` | Tabela `profiles`, regras de acesso do banco e função de excluir conta |
| `privacidade.html` | Política de privacidade |
| `config.example.js` | Modelo da configuração do Supabase |
