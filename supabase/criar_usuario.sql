-- Depois de criar o usuário em Authentication > Users > "Add user" (marque "Auto Confirm User"),
-- rode isto trocando o e-mail, o nome e o papel ('tecnico' ou 'coordenador').
-- Login "joao" no app = e-mail "joao@inspecoes.engieprev.app".
insert into public.perfis (id, nome, papel)
select id, 'João da Silva', 'tecnico' from auth.users where email = 'joao@inspecoes.engieprev.app'
on conflict (id) do update set nome = excluded.nome, papel = excluded.papel;
