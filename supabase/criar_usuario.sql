-- Cria (ou atualiza a senha de) um usuário do app. Troque os 4 valores da primeira linha e rode no SQL Editor.
-- Login no app = a parte antes do @ (ex.: "leonardo").
do $$
declare v_email text := 'leonardo@inspecoes.engieprev.app'; v_senha text := 'TROQUE_ESTA_SENHA'; v_nome text := 'Leonardo de Jesus'; v_papel text := 'coordenador';
        v_id uuid;
begin
  select id into v_id from auth.users where email = v_email;
  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
      extensions.crypt(v_senha, extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_id, v_id::text, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), 'email', now(), now(), now());
  else
    update auth.users set encrypted_password = extensions.crypt(v_senha, extensions.gen_salt('bf')), updated_at = now() where id = v_id;
  end if;
  insert into public.perfis (id, nome, papel) values (v_id, v_nome, v_papel)
  on conflict (id) do update set nome = excluded.nome, papel = excluded.papel;
end $$;
