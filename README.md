# Revisão e plano de evolução do marketplace

Este documento reúne o plano de evolução original e o estado atual da implementação. A seção **Estado implementado** descreve o que já foi construído; as demais seções mantêm requisitos e sugestões para as próximas etapas.

## Estado atual do projeto

- API Node.js/Express com MySQL, autenticação JWT e módulos em `src/`.
- Interface principal servida de `public/index.html`, com CSS e JavaScript separados.
- Migrações versionadas em `migrations/`, aplicadas pelo comando explícito `npm run migrate`.
- `frontend_cliente.html` redireciona para a interface principal.
- `public/documentacao.html` documenta os contratos atuais.

## Estado implementado

- Configuração por ambiente, usuário MySQL dedicado para execução da aplicação, `.env.example`, `.gitignore`, Helmet, limite de JSON, CORS configurável, tratamento centralizado de erros e encerramento gracioso.
- Cadastro/login com bcrypt, JWT, limitação de tentativas e papéis comprador/vendedor/admin; produtos públicos paginados e gerenciamento isolado por vendedor.
- Catálogo em cartões, busca, categoria, faixa de preço, nota mínima e ordenação por recentes, preço, avaliações ou vendas concluídas; edição de anúncios e mensagens toast.
- Carrinho persistido: adicionar/remover/alterar quantidade **não reserva nem reduz estoque**. A disponibilidade é conferida novamente no checkout.
- Consulta de CEP pelo ViaCEP com fallback BrasilAPI, retorno de logradouro/complemento quando disponíveis, timeout, cache em memória e cache persistente no MySQL por 30 dias. O CEP e o endereço podem ser editados no perfil; no catálogo só aparece cidade/UF.
- Perfil autenticado com `GET /perfil` e `PUT /perfil`, edicao de nome, e-mail, telefone pessoal e endereco, validacao do CEP no servidor e confirmacao da senha atual quando o e-mail e alterado. Vendedores tem cadastro de loja em tabela propria, com CNPJ, nome, telefone comercial, e-mail e descricao; CNPJ nao pode ser trocado pelo perfil apos salvo. Os anuncios mostram o nome da loja, nunca o CNPJ ou telefone privado.
- Checkout agrupa itens por vendedor, calcula estimativa regional por padrão e aceita cupons. Com `FRETE_MODO=correios`, usa as APIs oficiais de Preço e Prazo quando token, contrato/serviços e dimensões estiverem configurados. Simular/consultar frete não cria pedido nem altera estoque.
- `POST /checkout/finalizar` recalcula preços, cupom e opções no servidor e, em transação, cria pedidos por vendedor, reserva a quantidade comprada por baixa de estoque e esvazia o carrinho. Idempotência evita pedido duplicado; cancelamento/expiração devolve estoque uma única vez.
- Pedidos podem ser acompanhados e cancelados antes do avanço do envio; há histórico de status e abertura de solicitação de atendimento. Avaliações só podem ser enviadas após entrega.
- **Limites atuais:** pagamento não está integrado e nenhum valor é cobrado; frete é uma estimativa regional, não cotação de transportadora; o código de rastreio fica vazio até existir envio real. A classificação de datas considera dias úteis sem calendário de feriados. Antes de produção, integrar pagamento e transportadora, validar regras comerciais/legais e configurar monitoramento e backups.

### Preparação local

1. Faça backup do banco antes de aplicar alterações.
2. Copie `.env.example` para `.env`, configure os dados locais e defina `JWT_SECRET` com pelo menos 32 caracteres aleatórios. Não compartilhe nem versione `.env`.
3. Instale dependências com `npm install`.
4. Para aplicar migrações, configure temporariamente ou no ambiente local `MIGRATION_DB_USER` e `MIGRATION_DB_PASSWORD` com uma conta que possa alterar o schema; execute `npm run migrate`. O comando registra cada arquivo aplicado em `schema_migrations` e pula os já aplicados.
5. Configure `DB_USER` e `DB_PASSWORD` para uma conta de aplicação com permissões de leitura/escrita necessárias e inicie com `npm start` (ou `npm run dev` durante desenvolvimento).

As migracoes 001 a 005 foram aplicadas no banco local loja. A migracao 006_lojas_contato.sql adiciona telefone ao perfil, cria a tabela lojas e preenche fichas basicas para vendedores existentes sem inventar CNPJ. Execute npm run migrate (ou rode o arquivo SQL 006 no MySQL) antes de iniciar esta versao. O script preserva registros e deixa vendedores antigos completarem os dados comerciais pelo perfil. O validador do CNPJ confere formato e digitos verificadores, mas nao confirma a titularidade junto a Receita Federal.
O executor `npm run migrate` deste projeto esta configurado para MariaDB 10.4 ou superior. Se seu servidor for MySQL, aplique os arquivos SQL pela ferramenta do banco (Workbench ou cliente `mysql`), apos backup, e confira o esquema antes de iniciar o servidor.

### Ativar cotação oficial dos Correios

O modo padrão continua sendo `FRETE_MODO=estimativa`, que exibe uma aproximação claramente identificada. Para usar as APIs dos Correios, habilite no contrato os serviços de Preço e Prazo, obtenha um token CWS e configure no `.env`:

```env
FRETE_MODO=correios
CORREIOS_TOKEN=TOKEN_GERADO_NO_CWS
CORREIOS_BASE_URL=https://api.correios.com.br
CORREIOS_PAC_CODE=03298
CORREIOS_SEDEX_CODE=03220
CORREIOS_CONTRATO=
CORREIOS_DR=
```

Nunca coloque o token no frontend, no README ou em commits. Para homologação, use a URL e as credenciais de homologação dos Correios. O modo oficial exige peso e as três dimensões preenchidas nos anúncios; o backend agrega os itens do vendedor em um pacote, calcula o preço e o prazo no servidor e retorna somente serviços disponíveis. O código atual envia o peso total e usa comprimento acumulado com maior largura/altura como aproximação de embalagem conjunta; para produção, o vendedor deve informar a embalagem real do pedido ou deve ser adotado um algoritmo de empacotamento.

Os Correios restringem as APIs de Preço e Prazo a clientes com contrato e serviços habilitados (códigos 38202 e 38210). A cotação usa o contrato configurado pela plataforma; confirme com os Correios que esse contrato e a operação de postagem cobrem os vendedores que usarão o marketplace. Consulte os manuais oficiais de [API Preço](https://www.correios.com.br/atendimento/developers/manuais/manual-api-preco-1), [API Prazo](https://www.correios.com.br/atendimento/developers/manuais/manual-api-prazo) e [API Token](https://www.correios.com.br/atendimento/developers/manuais/manual-uso-da-api-token). Sem token e habilitação, o modo Correios retorna mensagem de configuração ausente; não substitui por preço inventado.

### Demonstração manual dos acessos

Com a API iniciada em `http://localhost:3000`, estes comandos demonstram catálogo público, rota protegida sem token e rota protegida com token. O `GET /meus-produtos` deve responder `401` sem autenticação.

```sh
# Público: deve responder 200 e listar anúncios publicados.
curl -i http://localhost:3000/produtos

# Protegido sem token: deve responder 401.
curl -i http://localhost:3000/meus-produtos

# Login: substitua os dados pelos de uma conta de vendedor já cadastrada.
curl -i -X POST http://localhost:3000/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"vendedor@exemplo.com","senha":"SENHA_DA_CONTA"}'

# Copie o token da resposta anterior e consulte anúncios da conta.
curl -i http://localhost:3000/meus-produtos \
  -H 'Authorization: Bearer COLE_O_TOKEN_AQUI'

# Consulta pública de produto por ID e CEP com os campos de endereço.
curl -i http://localhost:3000/produtos/1
curl -i -X POST http://localhost:3000/cep/consultar \
  -H 'Content-Type: application/json' \
  -d '{"cep":"01001-000"}'
```

O navegador da aplicação permite consultar um anúncio pelo ID usando “Já tem o código do produto?”. O endpoint de CEP tenta primeiro o ViaCEP, que inclui `logradouro`, e usa a BrasilAPI como alternativa. Alguns CEPs gerais não possuem logradouro ou bairro; nesses casos esses campos ficam vazios e a interface informa o que estiver disponível.

## Alterações prioritárias

### 1. Isolar os produtos por vendedor — prioridade crítica

O isolamento por vendedor foi implementado no servidor. As recomendações abaixo permanecem como critérios de manutenção e auditoria.

- Confirmar a existência e integridade de `produtos.vendedor_id` (já presente no SQL enviado) e remover o `DEFAULT 1` por migração segura; novos produtos recebem o proprietário somente de `req.usuario.id`.
- Ao criar, preencher essa associação a partir de `req.usuario.id`; nunca confiar num ID de vendedor enviado pelo navegador.
- Nas rotas de edição e exclusão, consultar/alterar o produto apenas quando também pertencer ao vendedor autenticado.
- Definir quais dados podem ser públicos e quais ficam disponíveis somente ao vendedor ou à administração.
- Prever papéis/permissões, como comprador, vendedor e administrador, quando necessários.

### 2. Corrigir a configuração para implantação

- Mover host, usuário, senha, nome do banco, porta da API e demais configurações para variáveis de ambiente.
- Não usar o usuário `root` nem senha vazia no banco. Criar um usuário específico para a aplicação com permissões mínimas.
- Manter segredos fora do repositório; versionar um `.env.example` com nomes de variáveis e valores fictícios, e garantir que `.env` esteja no `.gitignore`.
- Trocar a URL fixa `http://localhost:3000` do frontend por configuração compatível com desenvolvimento e produção. Em produção, servir a aplicação por HTTPS.
- Restringir CORS aos domínios autorizados quando frontend e API estiverem em origens diferentes.

### 3. Corrigir e completar autenticação e contas

- Criar fluxo de cadastro de conta com validação e senha armazenada somente como hash bcrypt.
- No login, validar tipos, formato e limites dos campos; manter resposta genérica para credenciais inválidas.
- Retornar os dados públicos necessários do usuário no login (por exemplo, ID, nome e papel), além do token. Atualmente `public/index.html` tenta ler `d.usuario.nome`, mas `/login` não envia `usuario`.
- Validar explicitamente emissor/algoritmo e claims do JWT, e planejar expiração/renovação e encerramento de sessão para produção.
- Aplicar limite de tentativas e controle de frequência na rota de login.
- Definir como proteger tokens no navegador. `sessionStorage` é simples para protótipo, mas scripts executados na página podem ler seu conteúdo; considerar cookie `HttpOnly`, `Secure` e `SameSite` junto com proteção CSRF.

### 4. Disponibilizar catálogo público

- Permitir listar e consultar anúncios publicados sem login.
- Exigir autenticação para publicar, editar anúncios, comprar e consultar dados privados.
- Não retornar `SELECT *`; montar explicitamente a resposta pública, sem campos internos.
- Adicionar filtros, busca, ordenação e paginação (por exemplo, categoria, faixa de preço, localização e vendedor).
- Definir estados de anúncio, como rascunho, publicado, pausado e removido.

### 5. Validar dados no servidor

A validação do navegador melhora a experiência, mas pode ser ignorada. O servidor deve validar tudo que grava.

- Rejeitar nome vazio ou composto apenas por espaços e limitar seu tamanho.
- Validar que preço seja numérico, finito e maior que zero, com precisão apropriada para dinheiro.
- Definir limites e validação para descrição, categoria, quantidade em estoque, imagens e demais campos.
- Validar IDs e tipos recebidos, retornando erros consistentes.
- Definir limites de tamanho de requisição e tratamento de JSON inválido.

### 6. Criar o fluxo de compra

Para levar o marketplace além do fluxo MVP implementado, planejar entidades e endpoints para:

- Carrinho e itens do carrinho.
- Adicionar/remover produto ou alterar quantidade no carrinho não reserva nem diminui estoque. O carrinho registra a intenção de compra; o estoque continua disponível até a confirmação/finalização do pedido.
- No checkout, calcular CEP, opções de frete e prazo antes de confirmar. Ao finalizar o pedido, conferir e descontar atomicamente a quantidade comprada; se pagamento for posterior, tratar o estoque como reserva vinculada ao pedido e liberá-lo uma única vez em cancelamento/expiração.
- Pedido e itens com cópia do preço e descrição relevantes no momento da compra.
- Estoque e prevenção de venda acima da quantidade disponível.
- Estados do pedido (por exemplo: aguardando pagamento, pago, enviado, concluído, cancelado e reembolsado).
- Comissão da plataforma, repasse ao vendedor, cancelamentos, reembolsos e disputas.
- Integração com provedor de pagamento; confirmar pagamento no backend por notificação confiável do provedor, não por um sinal enviado pelo navegador.
- Opções de entrega, rastreio e comunicação entre comprador e vendedor.

## Melhorias no frontend

- Usar `public/index.html` como cliente principal e remover ou atualizar `frontend_cliente.html` para evitar duas versões incompatíveis.
- A página antiga não envia JWT, embora as rotas de produto exijam token; também espera que `GET /produtos` retorne um array, enquanto a API retorna um objeto `{ usuario, produtos }`.
- Evitar `innerHTML` com dados de usuários. Na versão antiga, nome do produto é interpolado em HTML e em um `onclick`; isso pode quebrar a tela e permitir XSS. Criar elementos DOM e preencher textos com `textContent`.
- Na página atual, continuar escapando qualquer dado inserido em HTML e evitar adicionar manipuladores inline.
- Mostrar estados de carregamento, lista vazia, falha de rede e erros de validação com mensagens claras.
- Formatar preços com `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`.
- Tornar a interface responsiva e acessível: rótulos associados aos campos, foco visível, mensagens anunciadas e confirmação para ações destrutivas.
- Separar scripts e estilos dos documentos HTML conforme o projeto crescer.

## API, banco e manutenção

- Associar todas as operações de produto ao proprietário e usar consultas parametrizadas (o código atual já usa parâmetros `?` nas consultas mostradas).
- Criar migrações ou scripts versionados para tabelas, índices, chaves estrangeiras e alterações do esquema.
- Adicionar índices para consultas frequentes, como categoria, estado do anúncio, vendedor e data de publicação.
- Implementar tratamento centralizado de erros e respostas de API com formato consistente.
- Usar logs estruturados; evitar imprimir dados sensíveis e URLs que possam conter tokens ou informações privadas.
- Adicionar `helmet`, limite de requisições e configuração segura de proxy/HTTPS conforme o ambiente de hospedagem.
- Configurar health check e encerramento gracioso do servidor e do pool MySQL.
- Trocar o script de produção `node --watch server.js` por execução normal do Node ou por um gerenciador de processos/serviço de hospedagem. Manter `--watch` apenas no desenvolvimento.
- Atualizar `public/documentacao.html` junto com os contratos reais das rotas.
- Criar testes automatizados para autenticação, permissões por vendedor, validação, CRUD e fluxo de pedidos antes de lançar mudanças críticas.

## Sugestões para o negócio

- Começar com um nicho de produtos ou uma região específica. Um foco inicial facilita atrair vendedores e compradores e testar a operação.
- Entrevistar potenciais vendedores e compradores antes de investir em funcionalidades extensas. Descobrir problemas de cadastro, entrega, pagamento e confiança que sejam frequentes.
- Definir claramente como a plataforma ganha dinheiro: comissão por venda, assinatura, destaque pago ou combinação desses modelos.
- Tratar confiança como parte do produto: verificação de vendedores, avaliações após compra confirmada, regras de anúncio, suporte, denúncias e mediação de conflitos.
- Definir políticas de privacidade, termos de uso, regras de cancelamento e reembolso, além das obrigações legais aplicáveis ao negócio e aos pagamentos.
- Acompanhar métricas iniciais: vendedores ativos, anúncios publicados, conversão de visita em pedido, pedidos concluídos, cancelamentos, tempo de entrega e recompra.
- Começar com um MVP que permita publicar, encontrar e comprar produtos com segurança; adiar recursos sofisticados até validar a procura e a operação.

## Ordem recomendada de implementação

1. Corrigir credenciais/configuração, URL da API e a divergência entre as duas páginas cliente.
2. Criar cadastro de contas e separar permissões de comprador, vendedor e administrador.
3. Associar produtos às lojas/vendedores e impedir alterações entre contas.
4. Tornar o catálogo público e adicionar validação, filtros e paginação.
5. Modelar pedidos, estoque e estados da compra.
6. Integrar pagamento e entrega com fluxos de confirmação e tratamento de falhas.
7. Acrescentar moderação, avaliações, suporte, métricas e testes de regressão.

## Limites desta revisão

Os prompts abaixo foram preservados como registro dos requisitos que orientaram a implementação. Quando algum trecho disser que um endpoint ou recurso ainda não existe, considere-o como contexto histórico; para o estado atual, consulte a seção **Estado implementado** e `public/documentacao.html`. O código foi atualizado e as migrações foram aplicadas ao banco local, mas isso não substitui uma auditoria independente do ambiente de hospedagem. Antes de processar pagamentos ou dados reais, revise a implementação completa e as obrigações aplicáveis ao negócio.

## Prompt revisado (registro dos requisitos de evolução)

O texto abaixo está adaptado ao projeto existente. O código atual usa Node.js, Express, MySQL e HTML/JavaScript; portanto, não deve ser convertido para Java, Spring Boot, JPA ou Thymeleaf sem uma decisão explícita de reescrever toda a aplicação. Termos como `@Valid`, `@Version`, `JpaSpecificationExecutor`, `@ControllerAdvice` e `ResponseEntity` foram substituídos por padrões equivalentes para a stack atual.

Copie o prompt a seguir quando for solicitar a implementação:

> ## Objetivo
>
> Evolua este projeto para um marketplace de várias lojas e vendedores. Antes de editar, inspecione o repositório, incluindo `server.js`, `public/index.html`, `frontend_cliente.html`, `public/documentacao.html`, `package.json` e os arquivos de configuração/migração existentes. Preserve a stack atual de Node.js, Express, MySQL e HTML/JavaScript, salvo pedido explícito para migrar. Não presuma que tabelas ou colunas existem: confira o esquema disponível e crie migrações/scripts SQL versionados para as alterações necessárias. Não exponha nem imprima valores de `.env` ou outros segredos.
>
> Implemente em etapas coerentes, mantendo o projeto executável e atualizando a documentação. Não deixe funcionalidades importantes apenas simuladas no frontend. Se uma integração externa (pagamento, frete, e-mail ou armazenamento de imagens) não estiver configurada, crie uma interface de serviço e explique claramente o que depende de credenciais ou provedor externo; não finja que a operação real ocorreu.
>
> ## Estrutura e arquitetura
>
> Organize o código em módulos com responsabilidades claras, por exemplo:
>
> ```text
> src/
>   app.js
>   server.js
>   config/
>   routes/
>   controllers/
>   services/
>   repositories/       # somente se agregar valor sobre mysql2
>   middleware/
>   validators/
>   errors/
>   utils/
> migrations/           # ou db/migrations, conforme o projeto
> public/
>   index.html
>   assets/
> ```
>
> Mantenha SQL parametrizado com `mysql2/promise`, use pool de conexões e transações para operações que alterem conjuntamente pedido, itens e estoque. Evite criar camadas vazias só para imitar uma arquitetura Java. Centralize validações e erros, e mantenha controladores focados em HTTP e serviços focados em regras de negócio.
>
> ## Modelo de dados e regras
>
> Modele as tabelas relacionais necessárias, com chaves estrangeiras, índices, datas, estados e restrições apropriadas. Inclua pelo menos conceitos equivalentes a:
>
> - `users`: comprador, vendedor ou administrador, credenciais em hash bcrypt e dados mínimos necessários.
> - `stores`: loja e seu proprietário; um vendedor poderá ter uma ou mais lojas se essa regra for definida.
> - `products`: loja/vendedor proprietário, nome, descrição, preço positivo, quantidade em estoque, categoria, imagens e estado de publicação.
> - `carts` e `cart_items`: carrinho do comprador e quantidades por produto.
> - `orders` e `order_items`: comprador, loja/vendedor, endereço de entrega, valores, estado e cópia do nome/preço/quantidade do produto no momento da compra.
> - `reviews`: avaliação ligada a uma compra concluída, para que o selo “Avaliação verificada” seja verdadeiro.
> - Cupons, cálculo de frete, eventos/histórico de status e solicitações de suporte/disputa, conforme o escopo implementado.
>
> Defina explicitamente a regra de carrinho multi-loja. Se um checkout envolver vendedores diferentes, divida a compra em pedidos por loja ou implemente um pedido principal com subpedidos; registre frete, comissão, pagamento e repasse de forma rastreável para cada vendedor. Não misture estoque ou valores de lojas diferentes em uma única liquidação sem uma regra explícita.
>
> Use valores monetários em centavos inteiros ou `DECIMAL` no MySQL com conversão validada; não use ponto flutuante como fonte de verdade para dinheiro. Não aceite do cliente o preço final, o vendedor, o desconto calculado ou o total do pedido: recalcule no servidor com dados vigentes do banco.
>
> ## API e segurança
>
> - Padronize as respostas JSON de sucesso e erro, com campos previsíveis, por exemplo `{ "dados": ..., "mensagem": "..." }` e `{ "erro": { "codigo": "...", "mensagem": "...", "detalhes": [...] } }`. Use status HTTP corretos; não exponha stack traces, SQL ou detalhes internos ao cliente.
> - Crie middleware centralizado de erro equivalente ao papel de um `@ControllerAdvice`, além de middleware de validação de entrada. Retorne mensagens em português, claras e acionáveis.
> - Valide parâmetros, query strings e corpos no servidor (por exemplo, com uma biblioteca de schema/validação apropriada). Rejeite campos inesperados quando fizer sentido, entradas vazias, preços inválidos, quantidades negativas, CEP fora do formato e limites de tamanho excedidos.
> - Mantenha JWT verificado com algoritmo/claims esperados, expiração e segredo forte vindo do ambiente. Exija autorização por papel e propriedade: um vendedor nunca edita produto de outra loja, e um comprador só acessa seu carrinho, endereços e pedidos.
> - Torne o catálogo publicado público; proteja ações de vendedor, comprador e administração de acordo com o papel. Nunca confie em IDs de usuário/loja enviados pelo navegador.
> - Configure CORS por ambiente, limite de tentativas de login e frequência de chamadas, cabeçalhos seguros e limite de payload. Não registre senhas, tokens, dados de cartão ou informações pessoais desnecessárias.
> - Use variáveis de ambiente para porta, banco, segredo JWT, CORS e provedores. Não use usuário `root` ou senha vazia. Atualize `.env.example` com valores fictícios e confirme que `.env` não é versionado.
> - Para ações repetíveis como criação de pedido e confirmação de pagamento, use chave de idempotência ou mecanismo equivalente para evitar pedidos/cobranças duplicados.
>
> ## Pedidos, status e estoque
>
> Implemente estados de pedido em português ou códigos internos documentados, incluindo no mínimo `AGUARDANDO_PAGAMENTO`, `EM_SEPARACAO`, `ENVIADO`, `ENTREGUE` e estados necessários como `CANCELADO`, `REEMBOLSADO` ou `PAGAMENTO_RECUSADO`. Defina transições permitidas no servidor: por exemplo, permitir cancelamento pelo comprador somente antes do envio, respeitando também o estado de pagamento e as regras de reembolso.
>
> Registre cada mudança de estado com data/hora e responsável/origem. Para “tempo real”, escolha uma solução compatível com a hospedagem (SSE, WebSocket ou consulta periódica) e implemente um fallback claro; não prometa atualização instantânea se só houver atualização manual. Não permita que o cliente altere diretamente o status.
>
> Ao criar pedido, validar preço, cupom, frete e disponibilidade no servidor. Reservar/decrementar estoque atomicamente dentro de transação e impedir estoque negativo sob compras concorrentes. Se a atualização concorrente não puder ser concluída, retornar uma mensagem amigável para atualizar o carrinho. Restaurar estoque apenas quando a regra de cancelamento/reembolso permitir, sem duplicar a reposição.
>
> Pagamento deve usar provedor externo. Não armazenar número completo de cartão, CVV ou dados equivalentes. “Compra com 1 Clique” só pode usar token de pagamento seguro mantido pelo provedor, consentimento explícito e endereço salvo; nunca armazenar cartão bruto. Confirmar pagamento por webhook autenticado/validado do provedor, não por resposta do navegador.
>
> ## Carrinho, cupons e frete
>
> Crie endpoints documentados para consultar/alterar quantidades, remover itens, limpar carrinho, validar cupom, calcular frete e iniciar checkout. Recalcule totais no backend em cada etapa relevante. Uma ação de desfazer no frontend não deve reverter silenciosamente uma compra já confirmada nem uma transição irreversível; limite o desfazer a ações locais/reversíveis ou crie uma operação explícita e segura.
>
> Cupons devem ter regras verificadas no servidor: validade, limite de uso, elegibilidade, loja/categoria, valor mínimo e possibilidade de combinação. Para cupom expirado, informe que ele foi removido e permita consultar cupons ativos. Calcule frete por loja/destino usando provedor ou regra configurada; não rotule como “Frete Grátis” sem que o pedido seja elegível.
>
> ## Busca e catálogo
>
> Implemente paginação e filtros combináveis de categoria, faixa de preço, avaliação, frete grátis e ordenação (relevância, mais vendidos, menor preço e mais recentes). Valide e limite filtros no backend e use índices adequados; com MySQL, implemente consultas parametrizadas ou um construtor seguro equivalente às especificações do Spring Data, sem concatenar entrada do usuário no SQL.
>
> Adicione busca/autocomplete sem expor dados privados, histórico de pesquisas recente e produtos vistos recentemente com escolha consciente de armazenamento e opção de limpar. Mostre cartões uniformes com foto, título curto, preço, desconto verdadeiro, nota e vendas quando houver dados confiáveis. Mantenha especificações extensas na página do produto, em seções expansíveis.
>
> ## Interface e usabilidade
>
> Atualize `public/index.html` como experiência principal e alinhe/remova o cliente antigo `frontend_cliente.html` para não manter contratos divergentes. Use linguagem natural de comércio eletrônico brasileiro, como “Carrinho de Compras”, “Frete Grátis”, “Cupons da Loja” e “Avaliações verificadas”, sem mostrar nomes de tabelas, erros SQL ou termos técnicos ao consumidor.
>
> Implemente busca fixa no topo, cartões consistentes, estados de carregamento/spinner nas buscas, feedback/toast ao adicionar ao carrinho, estados vazios e mensagens de erro com ação de recuperação. Inclua barra de progresso do checkout e resumo persistente do pedido com imagens, itens e valores. Preserve os dados preenchidos ao voltar/editar endereço ou forma de pagamento.
>
> Permita editar quantidades e remover itens do carrinho. Use confirmação clara antes de excluir anúncio ou cancelar pedido. Desabilite “Finalizar Compra” até os dados obrigatórios de endereço e forma de pagamento estarem válidos, mas valide tudo novamente no servidor. Inclua acessibilidade por teclado, rótulos de formulário, foco visível, contraste e mensagens anunciadas por leitores de tela.
>
> Crie uma central de ajuda pesquisável, explicações curtas para frete/cupom e acesso a atendimento/disputa nos detalhes do pedido. Não invente avaliações, número de vendas, desconto, frete ou disponibilidade para preencher a interface.
>
> ## Escopo de entrega
>
> 1. Estrutura final de diretórios e breve explicação das responsabilidades.
> 2. Migrações/scripts SQL para tabelas, índices e restrições, sem destruir dados existentes; documente qualquer migração manual necessária.
> 3. Rotas, controladores, serviços, validações e middleware completos para contas/permissões, catálogo, carrinho, cupons, frete, checkout, pedidos, estoque, avaliações e suporte no escopo implementado.
> 4. Frontend HTML/JavaScript compatível com os endpoints reais e com as regras de UX acima. Continue usando a stack instalada; não adicione React, Tailwind ou outra dependência grande sem necessidade e sem integrar/buildar corretamente.
> 5. Atualização de `package.json`, `.env.example`, documentação dos endpoints e instruções de configuração local.
> 6. Resumo do que foi implementado, decisões e limitações de integrações externas, mudanças de banco e passos manuais necessários.
>
> Faça mudanças pequenas e coerentes. Não apague ou sobrescreva banco/dados do usuário. Não declare recursos concluídos se forem apenas protótipos. Depois de implementar, apresente o que mudou e os riscos ou integrações ainda pendentes.

## Prompt revisado para aprimorar o frontend (registro dos requisitos)

Este prompt foca na interface e nos três arquivos estáticos em `public/`. Ele considera o estado atual da API: produtos exigem JWT, `GET /produtos` retorna `{ usuario, produtos }`, e não existem endpoints de carrinho, compra ou pagamento. A interface não deve sugerir que essas operações estão concluídas quando o backend ainda não as implementa.

> ## Objetivo
>
> Inspecione primeiro `server.js`, `public/index.html`, `public/documentacao.html`, `frontend_cliente.html` e `package.json`. Atualize a experiência principal em `public/index.html` e crie `public/styles.css` e `public/app.js`. Preserve Node.js/Express, HTML, CSS e JavaScript sem framework/build, a menos que haja uma razão concreta e compatível com o projeto. Mantenha compatibilidade com os endpoints e o JWT que realmente existem; não altere o backend como parte desta tarefa sem necessidade explícita.
>
> Antes de implementar cada ação, confira seu endpoint, método, formato de entrada e resposta no servidor. O código atual ainda não oferece rotas de carrinho, pedidos, checkout ou pagamento, embora o SQL enviado contenha uma tabela `pedidos`. Se a tarefa incluir essa evolução, implemente o carrinho e checkout de verdade; até então, não apresente uma simulação de interface como compra real. Não invente dados de desconto, avaliações, vendas, disponibilidade ou frete.
>
> ## Arquivos e estrutura
>
> - Mantenha `public/index.html` apenas com estrutura semântica, conteúdo e referências externas a CSS/JS. Inclua `public/styles.css` e `public/app.js` por caminhos relativos corretos e use `defer` no script.
> - Extraia todo CSS da página para `public/styles.css` e todo JavaScript para `public/app.js`; não deixe blocos `<style>` ou `<script>` inline no HTML.
> - Remova ou atualize `frontend_cliente.html` para deixar claro que `public/index.html` é a versão principal, sem manter duas interfaces incompatíveis.
> - Preserve links úteis para documentação, rótulos em português brasileiro e metadados básicos de acessibilidade/responsividade.
>
> ## Identidade visual e layout
>
> Crie em `public/styles.css` um sistema simples de variáveis em `:root`: fundo `#F5F7FA`, cartões `#FFFFFF`, bordas `#E2E8F0`, texto `#1E293B` e uma cor primária consistente, por exemplo azul `#2563EB`. Defina também cores de sucesso, aviso e erro, raios, sombras, espaçamento e foco visível. Use Inter ou Plus Jakarta Sans do Google Fonts com fallback de sistema; a interface deve continuar legível se a fonte externa não carregar.
>
> Faça cabeçalho fixo ou sticky com marca, busca e área de conta; garanta que não cubra o conteúdo ao rolar ou em telas pequenas. A busca deve ter rótulo acessível, botão com nome acessível e estado de carregamento. Inclua filtros somente quando forem aplicados de verdade; a API atual não oferece filtros, portanto não mostre controles que aparentem filtrar dados sem fazê-lo.
>
> Troque a tabela por CSS Grid responsivo de cartões. Cada cartão deve usar imagem se houver URL válida, placeholder visual local/CSS se não houver, título limitado visualmente a duas linhas e preço formatado por `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`. Não afirme desconto, nota, vendas ou frete grátis se esses campos não existirem e não forem calculados por uma fonte real.
>
> Separe visualmente a vitrine das ferramentas de gerenciamento. Coloque cadastro/edição num `<dialog>` acessível ou gaveta que abre por botão “Novo produto”. Disponibilize editar/excluir apenas na área de gerenciamento. Se a API não possuir papéis/permissões, explique que a visibilidade do botão é apenas UX: a autorização real precisa ser imposta no servidor. Não trate uma conta autenticada como administradora automaticamente.
>
> ## Compatibilidade com a API existente
>
> - Use os endpoints atuais: `POST /login`, `GET /produtos`, `GET /produtos/:id`, `POST /produtos`, `PUT /produtos/:id` e `DELETE /produtos/:id`.
> - Envie `Authorization: Bearer <token>` em todas as chamadas protegidas e `Content-Type: application/json` quando houver corpo JSON.
> - Trate tanto a resposta de listagem `{ usuario, produtos }` quanto um array direto. Para respostas sem corpo, como `DELETE` com status 204, não tente chamar `response.json()`.
> - Trate respostas não-2xx, JSON inválido, falha de rede e token 401/expirado. Ao receber 401, limpe a sessão local, mostre mensagem clara e volte ao estado de login.
> - O login atual retorna `{ mensagem, token }`, não `usuario`. Use o nome presente na resposta apenas se a API vier a fornecê-lo; não tente decodificar JWT como se fosse validação nem assuma que a resposta atual tem `usuario`.
> - Não fixe `http://localhost:3000` em produção. Como o Express serve a pasta `public`, prefira URL relativa (mesma origem) quando frontend e API forem servidos juntos; se forem separados, centralize a URL base em uma configuração documentada compatível com desenvolvimento e produção.
> - A API exige login inclusive para listar produtos. Mostre o formulário/estado de login antes de solicitar o catálogo, a menos que o backend seja alterado separadamente para tornar a leitura pública.
> - O backend atual aceita apenas `nome` e `preco` ao criar/editar produto. Não envie imagem, desconto, categoria ou estoque até o endpoint e o banco suportarem esses campos; o placeholder deve funcionar sem URL de imagem.
>
> ## Segurança do DOM e dos dados
>
> - Não use `innerHTML` com valores da API, do usuário, de URL ou de busca. Construa cartões e opções com `document.createElement`, defina textos com `textContent`, atributos com APIs DOM e eventos com `addEventListener`.
> - Não gere manipuladores inline como `onclick` e não interpolar dados em HTML. Valide protocolos de URLs de imagem antes de atribuí-las; aceite apenas `https:` e, se necessário em desenvolvimento, `http:`.
> - Use `textContent` para mensagens e resultados de busca. Não confie na validação do navegador como proteção: o servidor continua responsável por validar entradas.
> - Mantenha o token em `sessionStorage` conforme o comportamento atual, sem colocá-lo em logs ou na interface. Documente que isso não substitui medidas de segurança no servidor.
>
> ## Estados e ações
>
> - Ao carregar a lista ou pesquisar, exiba skeleton/spinner com texto acessível (`role="status"`/`aria-live`) e desative temporariamente ações duplicadas.
> - Exiba toasts de sucesso e erro no canto da tela, com contraste adequado, sem depender apenas de cor e com anúncio para leitor de tela. Remova-os após um período razoável e permita dispensá-los.
> - Se não houver resultados, mostre estado vazio amigável e ação útil, como limpar busca ou cadastrar produto quando o usuário tiver acesso ao gerenciamento.
> - Mostre confirmação antes de excluir produto. Use `<dialog>` nativo ou componente acessível, com botões “Cancelar” e “Excluir”, foco inicial correto, fechamento por Escape e retorno do foco ao acionador.
> - O formulário de produto deve funcionar para criar e editar, validar nome e preço no cliente, mostrar erros junto aos campos, impedir envio duplicado e preservar os dados em caso de falha. Após sucesso, feche o modal, atualize a lista e anuncie o resultado.
> - A busca deve funcionar localmente sobre os produtos já carregados se não houver endpoint de busca; identifique esse limite e não finja que existe busca/filtro no servidor.
> - Permita limpar/fechar modal, sair e recuperar estados vazios sem recarregar a página. Confirme ações destrutivas; não crie botão “desfazer” que prometa restaurar algo após exclusão definitiva sem suporte da API.
> - Quando o carrinho e checkout forem implementados, adicionar um item ou alterar/remover sua quantidade não pode reduzir nem reservar o estoque. Exiba o carrinho e permita continuar comprando; recalcule disponibilidade no servidor ao consultar e, obrigatoriamente, ao finalizar pedido.
>
> ## Entrega
>
> Entregue o conteúdo completo e atualizado dos arquivos `public/index.html`, `public/styles.css` e `public/app.js`, informando o caminho de cada arquivo. Atualize `public/documentacao.html` se o comportamento ou a navegação documentada mudar. Explique quais recursos funcionam com a API atual e quais dependem de futuras alterações de backend, especialmente carrinho, compra, permissões, imagens, filtros e pagamentos. Não adicione dependências sem necessidade.

## Prompt revisado para proteger e evoluir o backend (registro dos requisitos)

Este prompt adapta a solicitação de backend à aplicação existente em Node.js, Express e MySQL. Antes de executá-lo, confira o esquema real do banco: o servidor atual consulta `usuarios.senha`, enquanto a proposta usa `senha_hash`; uma migração não pode simplesmente presumir que a tabela ainda não existe ou descartar contas/produtos já cadastrados.

> ## Objetivo e limites
>
> Inspecione `server.js`, `package.json`, `.env` sem exibir seus valores, `.gitignore` se existir, arquivos de migração e os clientes/documentação atuais. Preserve Node.js, Express, `mysql2/promise`, `bcrypt` e `jsonwebtoken`; não reescreva em Java/Spring. Faça as alterações necessárias no backend e nos clientes afetados. Não imprima, copie para a resposta nem versione segredos. Não apague tabelas, usuários ou produtos existentes.
>
> Antes de mudar o esquema, identifique a versão do MySQL e as colunas/tabelas presentes. Crie migração versionada e um guia que explique backup, pré-requisitos e execução. `CREATE TABLE IF NOT EXISTS` não atualiza uma tabela que já existe; não trate isso como prova de que o esquema foi migrado. Faça a migração de forma compatível com a versão de MySQL documentada, registre/aplique cada migração uma única vez ou verifique explicitamente a existência de tabelas, colunas, índices e chaves estrangeiras. Não use comandos destrutivos. Explique qualquer etapa de preenchimento de dados legados e não invente um proprietário para produtos antigos.
>
> ## Configuração e segurança HTTP
>
> - Carregue configurações com `dotenv` e valide no início as variáveis obrigatórias: `PORT`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `JWT_SECRET` e `CORS_ORIGIN`. Use senha/segredo fictícios apenas no `.env.example`; não forneça segredos de produção.
> - Remova credenciais fixas do código. Use um usuário MySQL exclusivo da aplicação com permissões mínimas, sem `root` ou senha vazia. Garanta que `.env` esteja em `.gitignore`; se já tiver sido commitado, explique que a credencial deve ser rotacionada.
> - Configure `express.json({ limit: '100kb' })`, cabeçalhos com `helmet` (adicione a dependência se necessária e atualize o lockfile) e CORS restrito a uma lista de origens configurada. Documente como lidar com chamadas sem `Origin` em desenvolvimento e não habilite credenciais CORS sem necessidade.
> - Não registre tokens, senhas, corpo de autenticação ou dados pessoais desnecessários. Use TLS na implantação e configure corretamente proxy confiável somente se a hospedagem exigir.
>
> ## Migração e compatibilidade com dados existentes
>
> Crie, por exemplo, `migrations/001_vendedores_e_catalogo.sql` e inclua instruções para executá-la no MySQL local. Defina `usuarios` com ID, nome, e-mail único, hash de senha, papel e data de criação, e amplie `produtos` com descrição, categoria, URL da imagem, estoque, estado de publicação e associação ao vendedor.
>
> A migração deve considerar os nomes já usados pela aplicação (`senha` versus `senha_hash`, e as colunas atuais de `produtos`). Preserve hashes existentes se puderem ser identificados com segurança; não recodifique nem redefina senhas. Caso seja preciso renomear/copiar uma coluna, faça uma transição compatível e documentada. Para produtos antigos sem vendedor, mantenha `vendedor_id` anulável durante a transição ou forneça um plano explícito para associá-los após revisão; não os atribua silenciosamente a uma conta arbitrária.
>
> Adicione índices necessários para vendedor, categoria e estado, e chave estrangeira com política de exclusão definida conscientemente. Verifique possíveis duplicatas de e-mail antes de criar índice único. Documente a versão mínima de MySQL e como confirmar o resultado da migração. Não execute a migração automaticamente ao iniciar o servidor sem um mecanismo explícito e seguro.
>
> ## Cadastro, login e autorização
>
> - Implemente `POST /cadastro`: valide nome não vazio e com limite de tamanho, e-mail normalizado e válido, senha com no mínimo 8 caracteres e e-mail único. Armazene somente hash bcrypt (custo 10–12); nunca salve senha em texto puro. Responda com status apropriado e dados públicos, sem hash.
> - Implemente `POST /login`: resposta genérica para e-mail/senha inválidos, comparação bcrypt e JWT com `sub` de usuário, papel necessário para autorização e expiração definida (por exemplo, `2h`). Responda `{ token, usuario: { id, nome, email, papel } }`; nunca inclua `senha`/`senha_hash`.
> - Não permita que alguém se cadastre como `ADMIN` enviando um papel no corpo. Defina política segura para comprador/vendedor: preferencialmente cadastro público como `COMPRADOR` e fluxo explícito para habilitar vendedor, ou aceite `VENDEDOR` por escolha validada se esse for o modelo do negócio. O papel `ADMIN` deve ser atribuído somente por processo administrativo protegido. Não use `VENDEDOR` como padrão automático sem decidir conscientemente quem pode publicar.
> - Verifique assinatura, algoritmo esperado, expiração e claims do token. Recarregue ou valide papel no servidor de forma segura caso mudanças de permissão precisem invalidar tokens existentes.
> - Aplique rate limit no cadastro/login. Um limitador em memória é aceitável apenas para desenvolvimento/instância única; documente que produção com múltiplas instâncias precisa de armazenamento compartilhado (por exemplo Redis) e política adequada de proxy/IP. Evite bloquear indefinidamente usuários legítimos.
>
> ## Catálogo público e área do vendedor
>
> - Faça `GET /produtos` público e retorne somente produtos `PUBLICADO`, com paginação limitada (por exemplo, padrão 12 e máximo configurado), busca e categoria opcionais. Use parâmetros SQL (`?`) para valores; para ordenação, use mapa fixo de opções permitidas, nunca concatene entrada livre.
> - Faça `GET /produtos/:id` público apenas para produto publicado. Responda 404 para produto ausente, pausado ou removido para não expor anúncios privados.
> - Selecione colunas explícitas e somente dados públicos do vendedor com `JOIN`; nunca use `SELECT *` em endpoints públicos nem devolva e-mail, hash, dados internos ou objeto completo de usuário.
> - Implemente `GET /meus-produtos` autenticado, filtrado pelo ID do token, com estados apropriados. Produto legado sem vendedor não deve aparecer como pertencente a qualquer usuário.
> - `POST /produtos` exige perfil autorizado de vendedor/admin; valida nome, preço finito maior que zero, estoque inteiro não negativo, URL de imagem e limites dos demais campos. Associa o vendedor pelo token, ignorando qualquer `vendedor_id` enviado pelo cliente.
> - `PUT /produtos/:id` e `DELETE /produtos/:id` exigem autenticação e verificam propriedade no banco. Admin pode agir conforme regra documentada; vendedor só altera o próprio produto. Para produto de outro vendedor, retorne 403 conforme contrato solicitado (ou documente 404 se a política de privacidade da plataforma optar por não revelar sua existência; escolha uma regra consistente). Prefira pausar/remover logicamente anúncios com histórico de venda, em vez de exclusão física quando isso preservar integridade de pedidos.
> - Trate valores de dinheiro sem ponto flutuante como fonte da verdade. Valide os limites de página e tamanho para evitar consultas sem limite.
>
> ## Respostas e erros
>
> Padronize erros JSON como `{ "erro": { "codigo": "...", "mensagem": "..." } }`, mantendo mensagens humanas em português e status HTTP corretos. Adicione middleware final de erro Express com assinatura apropriada; não envie stack trace, SQL nem mensagens cruas do MySQL ao cliente. Registre detalhes internos apenas no servidor sem dados sensíveis. Trate 404 de rota e JSON inválido com respostas coerentes. Não converta erros esperados de validação/autorização em 500.
>
> ## Frontend e documentação
>
> Atualize `public/app.js` e `public/index.html` somente conforme os arquivos que realmente existirem no momento da tarefa. Se a refatoração visual anterior ainda não tiver sido aplicada, não invente `app.js` nem sobrescreva o cliente atual às cegas: integre o cadastro e os novos contratos à interface existente, ou faça a refatoração solicitada em mudança coerente.
>
> Inclua formulário de cadastro e login. Mostre ações de editar/excluir apenas para produto próprio, comparando o ID do proprietário retornado pela API com o usuário autenticado, e só no modo de gerenciamento. Isso é conveniência visual: o servidor continua sendo a autoridade de autorização. Catálogo público pode ser visto sem token; chamadas de gestão enviam `Authorization: Bearer <token>`. Trate 401, 403, validações e sucesso com mensagens claras.
>
> Atualize `public/documentacao.html` com métodos, autenticação, parâmetros, exemplos de corpos/respostas e erros reais de cadastro, login, catálogo e gestão. Não documente carrinho, pedido, pagamento ou frete como existentes se ainda não foram implementados.
>
> ## Entregáveis e conclusão
>
> Entregue o `server.js` atualizado (ou módulos/middlewares separados com suas responsabilidades), migração SQL versionada, `.env.example`, `.gitignore` atualizado se necessário, frontend/documentação afetados e guia de execução local da migração. Informe arquivos alterados, variáveis necessárias, comandos para instalar dependências e iniciar a API, ordem de backup/migração e limitações restantes. Não mostre valores reais de `.env`.

## Prompt consolidado de CEP, entrega e checkout (registro dos requisitos)

Esta seção acrescenta o fluxo de CEP/frete solicitado e ajusta instruções anteriores ao banco de dados atual enviado pelo proprietário. **Ela prevalece sobre exemplos antigos deste README que presumam que ainda não existem colunas de CEP ou tabelas de produtos/pedidos, ou que descrevam o carrinho como indisponível para implementação.** Para a regra de estoque, carrinho e finalização, siga esta seção como fonte única de verdade:

> ## Objetivo
>
> Implemente consulta de CEP, localização de origem do vendedor, estimativa de entrega e simulação de pedido neste marketplace em Node.js, Express, MySQL (`mysql2/promise`) e HTML/CSS/JavaScript. Antes de alterar, leia `server.js`, `package.json`, `.env` sem imprimir seus valores, os arquivos reais em `public/`, a documentação e o SQL atual do banco. Preserve dados existentes; não recrie tabelas por cima, não faça `DROP`, não sobrescreva contas e não gere rastreios fictícios.
>
> ## Banco atual: ponto de partida obrigatório
>
> O esquema informado já possui:
>
> - `usuarios`: `nome`, `email`, `senha`, `papel`, `cep`, `cidade`, `estado`, `bairro`, `criado_em`.
> - `produtos`: `vendedor_id`, `nome`, `descricao`, `preco`, `categoria`, `imagem_url`, `estoque`, `status`, `criado_em`.
> - `pedidos`: comprador, vendedor e produto, snapshot de nome/preço, quantidade, CEP de origem/destino, cidade/UF de destino, modalidade, frete, prazo, total, status, `codigo_rastreio` obrigatório e data de criação.
>
> Antes de escrever SQL, confira o esquema real e a versão do MySQL. `CREATE TABLE IF NOT EXISTS` não atualiza tabelas já existentes, e `CREATE INDEX` repetido pode falhar. Crie `migrations/002_enderecos_e_frete.sql` compatível com essa realidade: não adicione novamente campos `cep`, `cidade`, `estado`, `bairro` ou de produto que já existam; aplique apenas mudanças necessárias, com verificação de colunas/índices/chaves estrangeiras adequada à versão do MySQL e sem perda de dados. Inclua instruções de backup e execução manual; não rode a migração silenciosamente no início do servidor.
>
> Trate explicitamente estas questões do esquema existente:
>
> - `usuarios.senha` deve guardar somente hash bcrypt. Não redefina senhas nem copie texto puro para outro campo. Se renomear para `senha_hash`, faça migração compatível e atualize o servidor; caso contrário, documente que `senha` contém hash para manter compatibilidade.
> - `usuarios.papel` tem padrão `VENDEDOR`. Não permita que o cadastro público envie `ADMIN`. Decida/documente se o novo usuário começa como `COMPRADOR` e solicita habilitação de vendedor, ou se escolhe `VENDEDOR` por um fluxo validado. Preserve a conta inicial existente.
> - `produtos.vendedor_id` tem `DEFAULT 1`. Remova esse default em migração segura depois de verificar os produtos existentes. Produtos novos devem receber vendedor exclusivamente de `req.usuario.id`; produtos antigos com proprietário incerto precisam de revisão, sem atribuição silenciosa.
> - `pedidos.codigo_rastreio` é obrigatório no esquema atual. Uma simulação não tem remessa nem rastreio. Ajuste-o com migração compatível para aceitar `NULL` até haver envio real, ou mantenha o contrato de pedido existente sem criar linhas de pedido para simulações. Não invente código de rastreio.
> - Carrinho não é pedido: adicionar itens, remover itens e mudar quantidades não reduz estoque. Cotação de frete e `POST /pedidos/simular` também não reduzem estoque.
> - Um único conjunto de endereço em `usuarios` é adequado apenas se cada usuário tiver um endereço atual. Para múltiplos endereços, lojas por vendedor ou histórico imutável do endereço de entrega, proponha uma tabela separada de endereços/lojas e migração incremental, sem ampliar o escopo sem explicar a necessidade.
>
> Use `DECIMAL(10,2)` no banco com conversão segura (ou centavos inteiros na lógica); nunca use `Number` de ponto flutuante como fonte de verdade para cálculos monetários.
>
> ## Serviço de CEP
>
> Crie `src/services/cepService.js` (ou ajuste a estrutura existente) para remover pontuação e validar exatamente oito dígitos. Consulte primeiro BrasilAPI em `https://brasilapi.com.br/api/cep/v1/{cep}` e use ViaCEP como fallback em `https://viacep.com.br/ws/{cep}/json/`. Normalize as respostas para um formato interno único: CEP, bairro, cidade/localidade, UF e, se disponível, região.
>
> Use timeout, tratamento de indisponibilidade, cache em memória com TTL e limite de tamanho, e não armazene em cache erros temporários como se fossem CEPs inexistentes. Faça consultas sob demanda e aplique rate limit; não consulte a cada tecla nem faça varreduras. Se ambos os provedores falharem, informe indisponibilidade temporária; se responderem que o CEP não existe, explique que o cliente deve conferir os oito dígitos. Não exponha erros crus dos provedores ao navegador.
>
> ## Endereço de vendedor e comprador
>
> - No cadastro/atualização de perfil do vendedor, exija CEP de origem válido. O servidor consulta o serviço e salva CEP normalizado, cidade, UF e bairro devolvidos; não confie em cidade/UF digitados pelo cliente.
> - Implemente `PUT /perfil/endereco` autenticado para atualizar o endereço de origem do vendedor. Para perfil de comprador, permita salvar/alterar o CEP de destino. A autorização deve verificar papel e usuário autenticado.
> - Nunca mostre o CEP completo nem endereço residencial do vendedor nos cartões. Mostre apenas cidade/UF (por exemplo, “Enviado de Sena Madureira - AC”), se houver endereço válido.
> - A consulta do CEP no simulador pode ser feita sem salvar o perfil. Pré-preencha com o CEP salvo quando disponível e explique quando o CEP ainda não está cadastrado.
>
> ## Cotação/estimativa de frete
>
> Crie `POST /frete/calcular`, aceitando somente `{ produtoId, cepDestino, quantidade }` e, se realmente necessário, uma modalidade solicitada. Valide produto publicado, quantidade inteira positiva, estoque, CEP e limites de entrada. Busque no servidor o preço, vendedor, CEP de origem e os demais dados do produto; ignore qualquer valor/preço/CEP de origem enviado pelo navegador.
>
> Prefira cotação por integração de transportadora/provedor configurado no backend. **CEP de origem e destino, sozinhos, não bastam para cotação real**: acrescente peso e dimensões do produto/volume às tabelas e ao cadastro, se o provedor exigir esses dados. Tokens de integração ficam somente no ambiente do servidor.
>
> Se não houver provedor configurado, ofereça uma estimativa regional de demonstração baseada em regras explícitas e configuráveis. Identifique-a claramente como “estimativa aproximada, não cotação de transportadora”; não prometa prazo ou valor garantido. Não trate prefixo de CEP como distância exata. Retorne faixa de dias úteis e intervalo de datas quando a regra produzir apenas intervalo; informe que preparação do pedido, feriados e operação da transportadora podem alterar a previsão. Inclua modalidade padrão/expressa somente se houver regra/provedor correspondente.
>
> A resposta deve ser consistente e em português, por exemplo com origem/destino em cidade e UF, método de cálculo (cotação real ou estimativa), opções disponíveis com valor e faixa de prazo e validade da cotação quando aplicável. Calcule a data estimada no servidor com calendário de dias úteis documentado; não confie em data ou prazo enviado pelo navegador.
>
> ## Simulação de compra
>
> Implemente um carrinho real (persistido no banco para usuário autenticado, ou defina/documente outra estratégia) com operações para consultar, adicionar, alterar quantidade e remover itens. Adicionar ao carrinho ou mudar sua quantidade **não pode reservar nem descontar estoque**. O carrinho não garante disponibilidade futura; informe que estoque e preço serão confirmados novamente no checkout.
>
> No checkout, antes da confirmação, valide o CEP de destino e calcule frete/prazo para cada vendedor/remessa usando CEP de origem, CEP de destino e dados do pacote. Recalcule preço e total no servidor. A cotação/estimativa é uma etapa de consulta e **não altera o estoque**; se o cliente mudar o carrinho, endereço ou quantidade, recalcule.
>
> Separe os endpoints e seus efeitos: `POST /frete/calcular` ou `POST /pedidos/simular` apenas retorna a cotação/preview e não cria pedido pago nem desconta estoque; um endpoint explícito, como `POST /pedidos` ou `POST /checkout/finalizar`, confirma o pedido. A finalização deve executar uma transação MySQL: reler preço e disponibilidade, impedir compra do próprio anúncio, validar a cotação, conferir estoque de todos os itens e decrementar a quantidade comprada atomicamente. Se qualquer item falhar, reverta a transação inteira e informe qual disponibilidade mudou; nunca deixe estoque parcial descontado.
>
> Ao clicar em “Finalizar pedido”, a transação que cria o pedido deve descontar imediatamente do estoque disponível a quantidade de cada item, mesmo que o pedido fique `AGUARDANDO_PAGAMENTO`. Nesse intervalo, esse desconto funciona como reserva vinculada ao pedido. Se pagamento não for concluído dentro do prazo definido ou o pedido for cancelado antes do envio, devolva a quantidade ao estoque exatamente uma vez, com operação idempotente. Confirmação do pagamento não deve descontar novamente; ela apenas avança o status após validação do provedor. Use transação e chave de idempotência para impedir venda concorrente, estoque negativo e pedidos duplicados.
>
> A tabela atual `pedidos` guarda um único `produto_id` por linha. Para um carrinho com vários produtos, modele `pedido` e `pedido_itens` (ou crie pedidos separados por vendedor com itens associados), preservando preço/nome por item e total/frete por vendedor. Migre sem apagar pedidos existentes. Não crie um pedido real durante a prévia de frete.
>
> A prévia pode usar endpoint `POST /pedidos/simular`, mas deve ser identificada como “Simulação de entrega”, sem persistência desnecessária, cobrança, baixa de estoque ou código fictício de rastreio. A compra final gera um pedido real com status coerente (por exemplo, aguardando pagamento), e rastreio só é preenchido quando existir remessa real.
>
> ## Frontend
>
> Atualize os arquivos que existirem de fato. Se a refatoração anterior estiver aplicada, use `public/index.html`, `public/styles.css` e `public/app.js`; caso contrário, adapte a página ativa sem criar uma segunda interface divergente. Inclua CEP com máscara `00000-000`, aceite colagem com/sem hífen, consulte após oito dígitos com debounce e indicador de carregamento, e mostre cidade/UF confirmadas pelo servidor.
>
> Nos cartões, mostre apenas cidade/UF de origem do vendedor. “Adicionar ao carrinho” deve atualizar o carrinho sem alterar estoque. No checkout, permita revisar itens/quantidades, informar CEP salvo ou editável, obter opções de frete com faixa de prazo/datas e total atualizado, e então finalizar. A cotação não desconta estoque; somente a confirmação do pedido executa a transação de baixa/reserva descrita no backend. Desabilite finalizar até haver endereço e cotação válidos, mas valide tudo novamente no servidor. Identifique estimativa aproximada quando não houver transportadora.
>
> Construa DOM com `document.createElement`, `.textContent` e listeners; não use `innerHTML` com dados externos. Formate preço/frete em BRL com `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`. Preserve acessibilidade, estados de carregamento, mensagens de erro acionáveis e proteção contra cliques/envios duplicados.
>
> ## Entregáveis
>
> Entregue a migração `migrations/002_enderecos_e_frete.sql`, serviço de CEP, rotas/controllers/services/middlewares necessários, atualizações dos arquivos frontend existentes, documentação dos endpoints e guia rápido de backup/migração/execução local. Inclua exemplos de sucesso, CEP inválido/não encontrado, provedor indisponível, produto sem estoque, própria loja e simulação sem compra. Liste o que é cotação real e o que é estimativa demonstrativa, dependências externas e campos de peso/dimensão ainda necessários. Não altere dados ou mostre segredos.
