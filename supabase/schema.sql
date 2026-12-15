-- Gravador Vertical: tabela de perfis dos usuários.
-- E-mail e senha ficam no Supabase Auth (tabela auth.users; a senha é guardada só como hash).
-- Esta tabela guarda os dados do perfil e é preenchida sozinha a cada cadastro.
-- Rode uma vez no SQL Editor do Supabase (pode rodar de novo sem problema).

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nome text,
  email text,
  criado_em timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_nome_tamanho;
alter table public.profiles add constraint profiles_nome_tamanho check (char_length(nome) <= 80);

alter table public.profiles enable row level security;

-- Permissões mínimas: visitantes não tocam na tabela; quem está logado só lê
-- e só pode mudar o próprio nome (as regras abaixo limitam à própria linha).
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (nome) on public.profiles to authenticated;

drop policy if exists "perfil: ler o proprio" on public.profiles;
create policy "perfil: ler o proprio" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "perfil: alterar o proprio" on public.profiles;
create policy "perfil: alterar o proprio" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- Cria o perfil quando alguém se cadastra.
create or replace function public.criar_perfil()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, nome, email)
  values (new.id, left(new.raw_user_meta_data ->> 'nome', 80), new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Só o gatilho usa esta função: ninguém pode chamá-la pela API.
revoke execute on function public.criar_perfil() from public, anon, authenticated;

drop trigger if exists ao_cadastrar_usuario on auth.users;
create trigger ao_cadastrar_usuario
  after insert on auth.users
  for each row execute function public.criar_perfil();

-- Direito de exclusão (LGPD): a pessoa logada apaga a própria conta; o perfil vai junto (on delete cascade).
-- Só apaga a conta de quem chamou (auth.uid()), nunca a de outra pessoa.
create or replace function public.excluir_minha_conta()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'não autenticado';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.excluir_minha_conta() from public, anon;
grant execute on function public.excluir_minha_conta() to authenticated;
