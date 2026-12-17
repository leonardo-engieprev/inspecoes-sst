// Configuração da conexão com o banco de dados (Supabase).
// Enquanto estes campos estiverem vazios, o app funciona em MODO DEMONSTRAÇÃO:
// tudo fica guardado só neste aparelho.
window.APP_CONFIG = {
  supabaseUrl: "https://xdkjjmvgghlujnprfspl.supabase.co",      // ex.: "https://abcdefgh.supabase.co"
  supabaseAnonKey: "sb_publishable_rZgOw3ML9pXn7BT8K9bfeg_nGCOtWsB",  // chave publishable (anon public) do projeto
  dominioUsuarios: "inspecoes.engieprev.app" // usado quando o login é só um nome (sem @)
};
