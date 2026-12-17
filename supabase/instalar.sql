-- Execute este script UMA vez no Supabase: menu "SQL Editor" > New query > colar > Run.

create table if not exists public.perfis (
  id uuid primary key references auth.users(id) on delete cascade,
  nome text not null,
  papel text not null default 'tecnico' check (papel in ('tecnico','coordenador'))
);
create table if not exists public.inspecoes (
  id uuid primary key,
  cliente_id text,
  dados jsonb not null,
  atualizado_em timestamptz not null default now(),
  excluido boolean not null default false
);
create index if not exists inspecoes_atualizado on public.inspecoes(atualizado_em);
create table if not exists public.config (
  chave text primary key,
  valor jsonb not null,
  atualizado_em timestamptz not null default now()
);

alter table public.perfis enable row level security;
alter table public.inspecoes enable row level security;
alter table public.config enable row level security;

-- só usuários com login acessam os dados
drop policy if exists "perfis_ler" on public.perfis;
create policy "perfis_ler" on public.perfis for select to authenticated using (true);
drop policy if exists "insp_tudo" on public.inspecoes;
create policy "insp_tudo" on public.inspecoes for all to authenticated using (true) with check (true);
drop policy if exists "config_tudo" on public.config;
create policy "config_tudo" on public.config for all to authenticated using (true) with check (true);

-- pasta privada para as fotos
insert into storage.buckets (id, name, public) values ('fotos','fotos', false) on conflict (id) do nothing;
drop policy if exists "fotos_ler" on storage.objects;
create policy "fotos_ler" on storage.objects for select to authenticated using (bucket_id = 'fotos');
drop policy if exists "fotos_gravar" on storage.objects;
create policy "fotos_gravar" on storage.objects for insert to authenticated with check (bucket_id = 'fotos');
drop policy if exists "fotos_atualizar" on storage.objects;
create policy "fotos_atualizar" on storage.objects for update to authenticated using (bucket_id = 'fotos');

-- tabela simples usada só para manter o projeto ativo (o plano grátis pausa após 7 dias sem uso)
create table if not exists public.ping (id int primary key, em timestamptz default now());
insert into public.ping (id) values (1) on conflict do nothing;
alter table public.ping enable row level security;
drop policy if exists "ping_ler" on public.ping;
create policy "ping_ler" on public.ping for select to anon using (true);

-- permissões (projetos novos do Supabase não liberam tabelas novas automaticamente)
grant usage on schema public to anon, authenticated;
grant select on public.perfis to authenticated;
grant select, insert, update, delete on public.inspecoes, public.config to authenticated;
grant select on public.ping to anon, authenticated;
