// The pt-PT text of "What's new", for the version in progress and the ones after it.
// Keyed by version, then by the English section title in ChangelogModal.tsx; each section
// lists its items in the same order and number as the English ones (a test checks it).
// Older versions have no entry here and show in English.
import type { ChangelogTranslations } from '../lib/changelog-pure'

export const CHANGELOG_PT: ChangelogTranslations = {
  '3.23.0': {
    Chats: {
      title: 'Chats',
      items: [
        'Um chat que precisa de ti diz porquê: pede a tua permissão, tem uma pergunta, precisa que inicies sessão ou parou com um erro. O Início mostra-o em Precisa de ti, e a lista de chats, a barra de pendentes e o companheiro dizem o mesmo.',
      ],
    },
    Settings: {
      title: 'Definições',
      items: [
        'Comunicar um problema, no fundo do menu das Definições, abre uma issue já preenchida no GitHub com as versões e os últimos erros. O que parece privado é retirado, e vês e podes alterar tudo antes de enviar.',
      ],
    },
  },
  '3.22.1': {
    Security: {
      title: 'Segurança',
      items: [
        'A biblioteca que lê a informação das atualizações (js-yaml) passa para a 4.3.3, que corrige uma falha que permitia a um ficheiro malicioso esgotar a memória e fechar a app.',
      ],
    },
  },
  '3.22.0': {
    Projects: {
      title: 'Projetos',
      items: [
        'Projetos tem duas entradas acima da lista de projetos: Sessões, com as sessões de todos os projetos, e Artifacts, com todos os artifacts que elas criaram. Cada linha indica o projeto de origem.',
        'Mudar entre Ativas e Arquivadas enquanto um projeto carrega deixa de o deixar a carregar para sempre.',
      ],
    },
    Servers: {
      title: 'Servidores',
      items: [
        'O painel Containers de um nó Proxmox lista os containers do próprio nó (LXC), com shell, iniciar, parar e reiniciar. Um utilizador que não seja root precisa de sudo sem palavra-passe para o pct.',
        'O botão de atualizar dos painéis do servidor mostra um indicador a rodar enquanto lê.',
      ],
    },
  },
  '3.21.1': {
    Usage: {
      title: 'Utilização',
      items: [
        'A Utilização tem um separador Todos, que soma o Claude, o Codex e o Antigravity: o custo, o gráfico, os modelos e os projetos, e quanto custou cada ferramenta. O ecrã abre nele quando há mais do que uma ferramenta ligada.',
        'A Utilização deixa de ficar a carregar para sempre quando não é possível ler o histórico do Claude: passa a dizê-lo.',
      ],
    },
  },
  '3.21.0': {
    Usage: {
      title: 'Utilização',
      items: [
        'O custo estimado do Claude passa a estar certo: cada modelo é cobrado ao seu próprio preço de tabela, cache incluída, e um modelo sem preço conhecido aparece como tal. O que os subagentes gastam também passa a contar, no histórico e nos orçamentos, por isso os totais antigos mudam.',
        'O Codex mostra os projetos, os modelos e um custo estimado.',
        'Os custos podem aparecer em euros, à taxa mais recente do Banco Central Europeu: Definições, Geral, Moeda. Os orçamentos continuam a ser definidos em dólares.',
        'Os preços dos modelos e os novos modelos do Claude chegam uma vez por dia, sem esperar por uma versão nova do Argos.',
      ],
    },
    Chats: {
      title: 'Chats',
      items: [
        'Arrasta um chat para fora da janela principal, a partir da lista ou pelo cabeçalho, para o abrir numa janela própria.',
        'A janela própria de um chat tem uma só barra, com o estado, o menu e um botão para voltar à janela principal. Quando chega uma resposta, ou o CLI fica à tua espera, enquanto estás noutro lado, um aviso diz-to.',
        'Com vários painéis abertos, um chat largado fica na margem onde o largaste, e os outros painéis mantêm a ordem. Com três abertos, largar num dos lados passa a formar uma grelha 2×2 em vez de substituir um chat.',
      ],
    },
  },
  '3.20.0': {
    Usage: {
      title: 'Utilização',
      items: [
        'O histórico da Utilização tem um separador para cada ferramenta. O Antigravity mostra o custo estimado por dia, modelo e projeto, a partir das conversas neste computador e aos preços de tabela da Google; um modelo sem preço conhecido aparece como tal. O Codex mostra os tokens por dia, sem custo, porque só indica o total.',
      ],
    },
  },
  '3.19.1': {
    Usage: {
      title: 'Utilização',
      items: [
        'A Utilização diz quando um limite não pôde ser lido, põe todos os avisos em palavras e indica que conta tem folga. Atualizar mostra o custo novo sem esperar pela ferramenta mais lenta.',
      ],
    },
    Settings: {
      title: 'Definições',
      items: [
        'Uma conta do Codex sem sessão iniciada deixa de aparecer como ligada.',
      ],
    },
  },
  '3.19.0': {
    Terminal: {
      title: 'Terminal',
      items: [
        'Antigravity: um clique na caixa de texto põe lá o cursor e, no Windows, colar várias linhas passa a entrar inteiro. Antes, só as setas moviam o cursor, e a primeira linha do que colavas era enviada sozinha.',
      ],
    },
    Projects: {
      title: 'Projetos',
      items: [
        'Um projeto lista os artefactos do claude.ai que as suas sessões do Claude Code criaram ou atualizaram: passa de Sessões para Artefactos para os pesquisar, abrir um no browser, copiar a ligação ou voltar à sessão de onde veio.',
      ],
    },
    Usage: {
      title: 'Utilização',
      items: [
        'A Utilização mostra os limites reais do Claude, do Codex e do Antigravity lado a lado, com um cartão para cada um que tenhas ligado: quanto já gastaste de cada janela, quando reinicia e, ao ritmo atual, se dura até lá. Uma linha no topo diz qual é o limite que precisa de atenção e que ferramentas têm folga. O custo estimado do Claude, com o seu próprio filtro de contas e os orçamentos, vem abaixo.',
      ],
    },
  },
  '3.18.1': {
    Servers: {
      title: 'Servidores',
      items: [
        'Um servidor cuja shell escreve texto ao arrancar, ou que não oferece transferência de ficheiros, volta a ligar: antes, o terminal, a ficha e os contentores falhavam com os ficheiros. O painel Ficheiros diz agora porque está vazio e o que mudar no servidor, e os ficheiros voltam sem religar quando isso estiver feito.',
        'A ficha do servidor (funcionalidades experimentais) volta a fazer scroll no painel lateral quando é mais alta do que o painel, em vez de encolher as secções. A toda a largura, as secções repartem a largura em linhas, até 1400 px, com o botão das especificações ao lado delas.',
        'A sessão de um servidor (funcionalidades experimentais) tem um botão por cada CLI com caminho guardado no servidor: claude, codex e agy. Abre um novo separador nesse servidor com o CLI a correr na shell de início de sessão, a partir da pasta de projeto do servidor quando existe. O formulário do servidor aceita um caminho para o Codex e para o Antigravity, ao lado do do Claude.',
      ],
    },
  },
  '3.18.0': {
    Servers: {
      title: 'Servidores',
      items: [
        'Gerar chave, na folha das chaves SSH, aceita uma frase-passe opcional, com confirmação, para cifrar a nova chave privada. Guarda-a no formulário do servidor para o Argos ligar com a chave.',
        'Um chat num servidor espera que respondas ao que o ssh pergunta (uma frase-passe, uma palavra-passe, um código) antes de arrancar o CLI, e mostra a pergunta de imediato. A linha de arranque deixa de cair nessa pergunta.',
        'Uma ficha do servidor (funcionalidades experimentais) fica no lugar do painel Estado na sessão de um servidor: números grandes para a carga, a memória, o sistema de ficheiros mais cheio e o tempo ligado, os avisos dessa leitura, e secções de recursos, serviços e acesso que abrem e fecham e ficam como as deixares.',
        'Um servidor abre numa janela própria (funcionalidades experimentais), a partir de um botão na sua sessão: a shell, os ficheiros, os containers e a ficha, para teres noutro ecrã. A janela começa uma shell sua e só trabalha nesse servidor; os túneis, as palavras-passe guardadas e as aprovações ficam na janela principal.',
        'A ficha do servidor (funcionalidades experimentais) lê as especificações de um servidor quando pedes: sistema, discos e sistemas de ficheiros, endereços, portas à escuta e pacotes instalados com pesquisa, mais o uso de CPU e de rede para os números do topo. Corre comandos fixos só de leitura, sem sudo, e o Argos guarda a última leitura de cada servidor, com a hora, até fechar.',
        'A ficha do servidor (funcionalidades experimentais) tem uma vista Atividade: gráficos de CPU, memória, carga, rede e disco de hoje e de ontem, feitos com o que o sysstat do próprio servidor registou, e os últimos arranques, alterações de serviços e alterações de pacotes. É lida do servidor de cada vez, com comandos fixos só de leitura, sem sudo, e o Argos não guarda nada disto.',
        'A ficha do servidor (funcionalidades experimentais) pode ocupar toda a largura da sessão de um servidor: um botão no cabeçalho da sessão põe um resumo do servidor à esquerda e as secções em colunas ao lado, com o shell a continuar a correr por baixo, à distância de um clique.'
      ]
    },
    Performance: {
      title: 'Desempenho',
      items: [
        'A pesquisa nas conversas salta as que não podem conter o que escreveste, com um pequeno índice guardado que não contém o texto delas, por isso pesquisas por palavras específicas, e qualquer pesquisa dentro de um projeto, ficam muito mais rápidas.'
      ]
    },
    Settings: {
      title: 'Definições',
      items: [
        'As entradas do menu lateral, nas Definições, ficam numa só linha até à janela mais estreita, com o rótulo por cima. Arrasta uma entrada para a mudar de sítio, como antes.'
      ]
    },
    Interface: {
      title: 'Interface',
      items: [
        'Copiar ou guardar é confirmado da mesma forma em todo o lado: aparece um visto ao lado de «Copiado» ou «Guardado» por um momento e o botão volta ao normal. Antes, cada sítio trocava o rótulo à sua maneira, e um deles não voltava.',
        'Os botões pequenos são mais fáceis de acertar: o fechar de um separador de servidor ou de uma execução pendente, os de remover nas etiquetas, os botões das linhas no explorador de ficheiros e semelhantes aceitam agora um clique em qualquer ponto de uma área de 28 px à volta deles. O aspeto é o mesmo.'
      ]
    },
    Security: {
      title: 'Segurança',
      items: [
        'As intervenções só respondem à janela principal: o toast das aprovações, o companheiro, o assistente e as conversas destacadas já não conseguem iniciar, parar nem ler uma intervenção, gravar os relatórios nem abrir os ficheiros.'
      ]
    }
  },
  '3.17.0': {
    Servers: {
      title: 'Servidores',
      items: [
        'Ligar um servidor através de outro servidor guardado (um gateway) já não precisa do menu Alpha: a escolha «Ligar através de» está em todos os formulários de servidor e de grupo.',
        'O painel lateral de uma sessão de servidor tem uma linha de separadores só sua (Ficheiros, Histórico, Contentores, Estado), e cada painel guarda os seus botões numa barra por baixo, para que nenhum fique cortado num painel estreito. Nos Ficheiros, o caminho fica entre Subir e Atualizar.',
        'Os projetos de contentores começam fechados. Os que abrires, e a escolha «Só a correr», ficam guardados para este computador e para cada servidor.'
      ]
    },
    Interventions: {
      title: 'Intervenções',
      items: [
        'O histórico das Intervenções chega agora até ao início do registo: «Carregar intervenções mais antigas» lê a página seguinte, e o histórico de um servidor mostra mais do que as últimas 15.',
        'Quando um servidor deixa de responder a meio de uma intervenção (VPN caída, servidor em baixo), o espaço de trabalho avisa por cima do terminal, diz qual o comando cujo resultado ficou desconhecido e deixa-te verificar de novo a ligação.'
      ]
    },
    Planner: {
      title: 'Planeador',
      items: [
        'Fechar a ajuda do Planeador ou a importação do backlog para a execução do modelo que começou. Uma reflexão continua até ao fim e é guardada na sua semana.',
        'Parar uma execução do modelo no Codex ou no Gemini também termina, no Windows, os processos que ela arrancou, ao cancelar e ao esgotar o tempo.'
      ]
    },
    Performance: {
      title: 'Desempenho',
      items: [
        'Abrir um projeto depois de reiniciares o Argos já não volta a ler todas as transcrições: o que a lista de sessões mostra fica guardado, em privado, para as transcrições que não mudaram (Claude Code e Codex).',
        'As pastas WSL muito grandes no explorador de ficheiros passam a desenhar só as linhas visíveis, como as pastas remotas.',
        'WSL: ao abrir Projetos, todas as distros são consultadas ao mesmo tempo, e uma distro que não responde já não atrasa cada atualização duas vezes.'
      ]
    },
    'Language and first run': {
      title: 'Língua e primeiro arranque',
      items: [
        'Primeiro arranque: escolhes o idioma logo no primeiro ecrã, e um passo novo mostra onde começam as Intervenções, de onde vêm os runbooks e como ligar as notificações de sessão.',
        'Os erros de ficheiros remotos, de um plano da semana danificado ou do ficheiro de definições do Claude Code aparecem em português quando a app está em português.',
        'Linux e macOS: as mensagens do microfone, do atalho, da porta local e da importação deixam de apontar para definições ou limites do Windows.',
        'Utilização: numa janela estreita, o gráfico já não esconde a etiqueta do dia ao lado do destacado.'
      ]
    },
    Security: {
      title: 'Segurança',
      items: [
        'Um terminal de intervenção só arranca com a configuração que o Argos escreveu para ele, e adicionar um servidor MCP, enviar ficheiros e gravar o Planeador só aceitam pedidos bem formados, vindos da janela que os mostra.',
        'As versões são construídas com um npm fixo e trazem uma atestação de proveniência da build; o instalador deixa de levar em duplicado as bibliotecas do terminal e do markdown.'
      ]
    },
    'Under the hood': {
      title: 'Nos bastidores',
      items: ['O Argos corre agora sobre o Electron 45 (Chromium 156, Node 24).']
    }
  },
  '3.16.0': {
    Interventions: {
      title: 'Intervenções',
      items: [
        'Quando termina uma intervenção que alterou alguma coisa, o Argos escreve sozinho o relatório para o cliente, num ficheiro da pasta de relatórios chamado <date>-<runId>-cliente.md. Um diagnóstico só de leitura, uma execução ainda aberta e uma execução interrompida no arranque não têm relatório, e um ficheiro que já exista nunca é substituído.',
        'As intervenções arrancam a CLI só com as ferramentas de que precisam, e uma CLI que não o permita é recusada com uma frase clara, em vez de arrancar.',
        'Os comandos que acedem à rede, como uma verificação de TLS ou uma resolução de nomes, perguntam-te primeiro, mesmo durante um diagnóstico só de leitura.',
        'Os segredos de um comando (palavras-passe, tokens, chaves, credenciais em URLs) são mascarados na linha de syslog do servidor e no registo das intervenções. Ambos levam um hash curto, para que os dois registos continuem a bater certo.',
        'Os scripts que leem uma base de dados ou o ambiente só mostram ao modelo a forma do que encontram: os nomes das colunas e o número de linhas, se uma variável está definida, as consultas sem os valores. Para ver os valores reais, o Argos pergunta-te sempre primeiro, diga o runbook o que disser.',
        'Uma consulta mascarada à base de dados indica o número de linhas por intervalo (0, 1, 2 a 10, 11 a 100, mais de 100) e uma variável mascarada indica o comprimento por intervalo; os valores exatos só aparecem se aprovares que sejam mostrados.',
        'Um comando que aprovaste corre uma só vez: a palavra-passe sudo só é pedida quando o sudo recusou antes de correr o que quer que fosse.',
        'Um comando que o agente te propõe para correres é verificado pelo que realmente corre, através de wrappers e shells, e um comando que esconda o que corre é recusado.',
        'As palavras-passe na linha de comandos de mais clientes de bases de dados, de diretórios e de registries são mascaradas na linha de syslog e no registo das intervenções.',
        'Permitir um comando funciona da mesma maneira em todos os sítios onde se aprova: espera um instante depois de o pedido aparecer e ignora uma tecla que já estava premida, enquanto recusar é sempre imediato.',
        'O registo das intervenções guarda um manifesto por dia, assinala as escritas interrompidas e recusa correr um comando cuja decisão não foi possível registar.',
        'Escrever ficheiros num servidor é mais seguro: um ficheiro novo só aparece quando está completo, um que já exista é escrito no mesmo sítio e mantém o dono, as permissões e a etiqueta SELinux, uma escrita falhada indica a cópia de segurança a repor, e cada chamada SFTP tem um limite de tempo e termina com Parar.',
        'O ecrã inicial das Intervenções já não inicia sessão em todos os servidores guardados quando abre. Um servidor é verificado quando o escolhes ou premes Verificar, e o resultado fica guardado durante pouco tempo.',
        'Se o Argos for fechado, atualizado ou encerrado durante uma intervenção, pergunta primeiro; se confirmares que queres sair, as execuções terminam de forma limpa, e as que uma sessão anterior deixou abertas ficam fechadas no registo das intervenções como interrompidas.',
        'O que um servidor devolve (a saída de comandos e scripts, os ficheiros lidos) é mascarado antes de o modelo e o registo das intervenções o verem, a não ser que tenhas aprovado que fosse mostrado. As estimativas do plano numa consulta mascarada vêm por intervalos.',
        'Ao importar, o registo das intervenções de um colega para um dia que já tens fica guardado ao lado do teu. Cada execução regista quem a correu. Um servidor que deixa de responder avisa-te, e uma palavra-passe sudo recusada é pedida outra vez com outras palavras, mas não uma terceira vez.',
        'A explicação de um comando no «?» corre sem ferramentas, ou diz porque não consegue.',
        'Parar uma intervenção e remover um servidor MCP pedem um segundo clique.',
        '«Enviar palavra-passe» pergunta antes de escrever um segredo num prompt genérico.',
        'Recarregar a janela durante uma intervenção traz de volta o separador dela, ligado à mesma execução, com a aprovação, a pergunta ou o pedido de palavra-passe que estiver pendente.',
        'Um comando que o agente te entrega para correres tem agora «Correr no servidor», que abre o teu próprio terminal nesse servidor ao lado da intervenção, com o comando escrito na linha mas não enviado (funcionalidades experimentais).'
      ]
    },
    Servers: {
      title: 'Servidores',
      items: [
        'Os grupos de servidores e a etiqueta PROD deixaram de ser experimentais: agrupa os teus servidores por cliente e marca os de produção.',
        'Os túneis deixaram de ser experimentais: inicia um túnel a partir da sessão de um servidor, e os que estão configurados para arrancar sozinhos abrem quando ele liga.',
        'Os logs dos containers, o CPU e a memória em tempo real, e iniciar, parar e reiniciar (um container ou um projeto compose) deixaram de ser experimentais.',
        'A sessão de um servidor tem um painel Estado ao lado de Ficheiros, Histórico e Containers: carga e uptime, memória e swap, discos com um aviso a partir de 80% e um alerta a partir de 90%, unidades systemd com falha e os serviços que vigias. Lê os dados quando o abres e em Atualizar, e uma secção a que o servidor não conseguiu responder diz isso mesmo. A lista de serviços a vigiar está no formulário do servidor.',
        'Um gateway pode ser uma VM Windows (experimental): uma VPN do novo tipo «Comandos próprios (Windows, PowerShell)» corre as tuas próprias linhas de ligar, desligar e estado no Windows PowerShell do gateway, sem sh e sem sudo.',
        'Um servidor cuja chave mudou já pode ser tratado no Argos: o diálogo mostra lado a lado a impressão digital confiável e a apresentada, recusa por omissão e pode substituir a chave. O ecrã Chaves SSH lista todas as chaves de servidor confiáveis e permite esquecer uma.',
        'A ligação SSH a um servidor mantém-se aberta enquanto alguma coisa ainda a usar, como uma intervenção a correr um comando depois de fechares o último separador de sessão remota.',
        'Uma ligação SSH que falha é explicada numa frase, com o passo seguinte (recusada, servidor não encontrado, tempo esgotado, autenticação, chave ilegível, entre outros).'
      ]
    },
    Chats: {
      title: 'Chats',
      items: [
        'A lista de chats pode ser usada com o teclado: as setas, Home e End mudam de chat, Enter abre, F2 muda o nome e Delete elimina. Cada linha também diz o seu estado por palavras, para os leitores de ecrã.',
        'Eliminar um chat que está a correr ou à espera de uma aprovação pergunta primeiro.',
        'A paleta de comandos, eliminar um chat e fechar separadores de servidores atuam sobre o que está no ecrã nesse momento, e uma aprovação já respondida deixa de voltar depois de recarregar a janela.',
        'Quando a CLI de que um chat precisa não está instalada, o terminal diz qual é e mostra o comando que a instala.',
        'O Antigravity pergunta antes de correr o instalador, mostra o comando exato e lembra-se da tua resposta se aceitares.',
        'Abrir o Início já não acumula processos git nem janelas de consola em branco no Windows.',
        'Um prompt ou uma pasta com caracteres invulgares chega à CLI tal como foi escrito, ou o arranque é recusado.'
      ]
    },
    'Profile export': {
      title: 'Exportação do perfil',
      items: [
        'A janela de exportação pergunta para quem é o ficheiro. Um ficheiro de equipa leva os servidores, os grupos e os chats que marcares, sem chaves, segredos, credenciais, contas, definições nem registo das intervenções, e não precisa de frase-passe.',
        'Numa exportação pessoal, o registo das intervenções passa a viajar só dentro da parte protegida pela frase-passe; sem frase-passe fica de fora, e a janela avisa disso.',
        'Importar um ficheiro é mais rigoroso: as definições são juntadas uma a uma, as pastas em caminhos de rede são recusadas e listadas, e os servidores, as chaves de servidor e os ids de chats a que o ficheiro não podia ter direito ficam de fora e são contados no resultado.',
        'Uma importação que, ao descomprimir, passaria de um limite é recusada.'
      ]
    },
    'Accessibility and language': {
      title: 'Acessibilidade e idioma',
      items: [
        'O texto secundário e, no tema claro, as cores de estado e o botão principal atingem agora o contraste WCAG AA em todas as paletas, e o foco do teclado é visível em todo o lado.',
        'Cada coisa tem um só nome em toda a aplicação: Servers e Interventions em inglês, Servidores e Intervenções em português. Os valores em dinheiro, as contagens e os tamanhos de ficheiros seguem o idioma da aplicação.',
        'Quando não é possível ler o Planeador, um sprint, a lista de MCP ou a de servidores, a aplicação passa a dizê-lo, com a causa e a opção de tentar outra vez, e o Argos nunca grava por cima de um ficheiro que não conseguiu ler. Um ficheiro de sprint danificado é posto de parte e indicado pelo nome, enquanto os outros carregam.',
        'Teclado e leitores de ecrã: uma região de navegação, contadores e notificações anunciados, cartões e árvore de ficheiros utilizáveis com o teclado, e menos movimento quando o sistema o pede.',
        'Os terminais funcionam agora com leitores de ecrã: o suporte para leitores de ecrã liga-se sozinho quando o sistema indica que há um ativo, e pode ser forçado a ligado ou desligado em Definições > Aspeto.',
        'Mais arrumado em tamanhos pequenos: um só tamanho de 11 px para as etiquetas, mosaicos do assistente planos e cantos de janela que seguem as regras de forma, chips do menu lateral sem cor, problemas de atalhos mostrados ao lado da respetiva etiqueta, tabelas da Utilização que se empilham numa janela estreita, e nenhuma barra de deslocamento horizontal a mais nas Definições.',
        'As novidades aparecem em português quando a aplicação está em português, a partir desta versão; as versões anteriores ficam em inglês.'
      ]
    },
    Performance: {
      title: 'Desempenho',
      items: [
        'A saída dos terminais chega à janela em lotes, por isso um terminal com muita atividade fica mais fluido.',
        'A sincronização dos chats reaproveita uma transcrição que não mudou e faz uma passagem de cada vez.',
        'A Utilização mostra o relatório guardado com a hora a que foi feito, e só o botão de atualizar inicia uma nova recolha.',
        'As verificações em segundo plano nunca acordam uma distro WSL parada e não fazem nada enquanto não houver nenhuma janela no ecrã.',
        'O arranque mostra logo os teus chats guardados, sem esperar pelas verificações de início de sessão das CLIs.',
        'Uma pesquisa cancela a anterior, o gestor de etiquetas conta numa só passagem, e exportar um perfil grande gasta muito menos memória.',
        'O arranque faz menos antes de a janela aparecer: o lançador rápido é criado quando o usas pela primeira vez, a notificação das aprovações pouco depois da janela principal, e o catálogo de modelos faz uma passagem de descoberta em vez de duas.',
        'Utilização: os valores da última hora, da sessão de 5 horas e do orçamento de 7 dias passam a ser recalculados em cada visita (com 30 s de atraso, no máximo), em vez de virem da cache de histórico de 12 horas.',
        'Ficheiros remotos: uma pasta de um servidor com mais de mil entradas abre e desliza com fluidez, porque só são desenhadas as linhas visíveis.'
      ]
    },
    'Linux and security': {
      title: 'Linux e segurança',
      items: [
        'No Linux, o Argos encontra as CLIs instaladas através dos ficheiros rc da tua shell (nvm, fnm, volta, asdf), mesmo quando é aberto a partir de um lançador ou de uma AppImage.',
        'Os servidores, as credenciais, as chaves e o registo das intervenções guardados ficam com permissões de ficheiro privadas, e um Linux sem keyring é indicado como não cifrado, com o keyring que deves instalar.',
        'O Git, as CLIs dos agentes e os outros programas que o Argos arranca são procurados só no PATH ou em System32, nunca na pasta atual.',
        'O preenchimento de sprints e o standup correm só com as ferramentas de leitura da forja, em todos os fornecedores e no WSL. Com o Codex ou o Antigravity como fornecedor, correm no Claude Code e dizem-no, ou são recusados quando isso não é possível. O assistente do Planeador, o standup e o preenchimento desistem ao fim de um limite de tempo.',
        'A ajuda do Planeador, o rascunho do standup e a importação do backlog já podem ser cancelados enquanto correm; cancelar interrompe o modelo e não guarda nada.',
        'As atualizações das CLIs pelo npm instalam agora uma versão exata que é pública há pelo menos três dias, nunca a publicação mais recente de imediato, e nunca fazem recuar uma CLI que atualizaste à mão.',
        'Os terminais em servidores SSH ignoram as escritas na área de transferência enviadas pelo servidor.',
        'As aprovações, as palavras-passe sudo e as respostas do operador só são aceites a partir da janela que as mostra.',
        'Os erros do processo principal ficam escritos em logs/main.log, e as definições escritas por uma versão mais recente sobrevivem a ser abertas por esta.',
        'As versões publicadas trazem um ficheiro SHA256SUMS.'
      ]
    }
  }
}
