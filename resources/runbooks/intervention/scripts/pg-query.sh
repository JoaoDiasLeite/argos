#!/bin/bash
# pg-query.sh: uma query de leitura no PostgreSQL.
# Uso: pg-query.sh <base de dados> <sql>
# Corre dentro de BEGIN READ ONLY com SET LOCAL statement_timeout = '15s', e termina
# com ROLLBACK. Aceita só SELECT, WITH, SHOW e EXPLAIN (sem ANALYZE), uma instrução,
# sem comandos do psql e sem funções com efeitos que uma transação de leitura ainda
# permite (pg_terminate_backend, pg_sleep, lo_*, dblink*, set_config, ...).
# Liga como o utilizador SSH; se não conseguir e o sudo não pedir password, como postgres.
# Por omissão, um SELECT ou WITH mostra só os nomes das colunas e a ordem de grandeza do
# número de linhas (0, 1, 2 to 10, 11 to 100, more than 100): os valores são dados
# do cliente, e o número exato de linhas também diz algo deles. Só
# quando o Argos pede reveal nesta execução, depois de o operador aprovar, mostra as linhas
# e o número exato. SHOW sai inteiro. EXPLAIN (sem ANALYZE) não lê linhas, mas as
# estimativas de linhas do plano (rows=, Plan Rows) também dizem algo dos dados: sem
# reveal saem pelas mesmas faixas, e os custos, de onde se tiraria a estimativa, saem
# como "?".

export LC_ALL=C
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PGCONNECT_TIMEOUT=5
MAX_LINES=1000
shopt -s nullglob

REVEAL=0
# Só mostra os valores quando o Argos o pede nesta execução: o mesmo token aleatório no
# primeiro argumento e em ARGOS_REVEAL. A variável sozinha, já definida na conta, nunca
# basta. O argumento sai sempre daqui, para não chegar ao resto do script.
if [[ ${1:-} == --argos-reveal=* ]]; then
  [[ ${1#--argos-reveal=} =~ ^[0-9a-f]{32}$ && ${ARGOS_REVEAL:-} == "${1#--argos-reveal=}" ]] && REVEAL=1
  shift
fi
unset ARGOS_REVEAL

PSQL=""
AS_POSTGRES=0
# Vazio = socket local; senão -h 127.0.0.1, para quando o socket não está no sítio habitual.
PGH=()

# Funções que uma transação READ ONLY não trava, ou que executam SQL vindo de texto.
# As que executam SQL vindo de texto (query_to_*, *_to_xml*, ts_stat, ts_rewrite,
# crosstab*, connectby, xpath_table, pgr_*, dblink*) são recusadas pelo nome: dentro do
# texto que recebem, o nome de outra função pode vir partido por || e nenhuma regra o
# apanha. O que fecha esse caminho é esta lista de executores, não procurar nomes dentro
# de strings.
FORBIDDEN='(^|[^a-z0-9_$])(pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_sleep[a-z_]*|lo_[a-z_]+|dblink[a-z_]*|set_config|pg_advisory[a-z_]*|pg_try_advisory[a-z_]*|pg_notify|pg_read_[a-z_]+|pg_ls_[a-z_]+|pg_logdir_ls|pg_stat_file|pg_file_[a-z_]+|pg_switch_[a-z_]+|pg_create_[a-z_]+|pg_drop_[a-z_]+|pg_copy_[a-z_]+|pg_sync_replication_slots|pg_promote|pg_wal_[a-z_]+|pg_xlog_[a-z_]+|pg_logical_[a-z_]+|pg_replication_[a-z_]+|pg_start_backup|pg_stop_backup|pg_backup_[a-z_]+|pg_log_[a-z_]+|pg_stat_reset[a-z_]*|pg_stat_statements_reset|pg_import_[a-z_]+|pg_restore_[a-z_]+_stats|pg_clear_[a-z_]+_stats|pg_set_[a-z_]+_stats|pg_truncate_visibility_map|brin_[a-z_]+|gin_clean_pending_list|binary_upgrade_[a-z_]+|[a-z_]*_to_xml[a-z_]*|query_to_[a-z_]+|ts_stat|ts_rewrite|crosstab[a-z0-9_]*|connectby|xpath_table|pgr_[a-z0-9_]+)([^a-z0-9_$]|$)'
# U&"..." / U&'...' (com o UESCAPE que os acompanha), já em minúsculas.
UNICODE_ESC="u&[[:space:]]*[\"']|(^|[^a-z0-9_\$])uescape([^a-z0-9_\$]|\$)"

find_psql() {
  if command -v psql >/dev/null 2>&1; then
    PSQL=$(command -v psql)
    return 0
  fi
  local p
  for p in /usr/pgsql-*/bin/psql; do
    [ -x "$p" ] && PSQL=$p
  done
  [ -n "$PSQL" ]
}

run_psql() {
  if [ "$AS_POSTGRES" = 1 ]; then
    sudo -n -u postgres "$PSQL" "${PGH[@]}" "$@"
  else
    "$PSQL" "${PGH[@]}" "$@"
  fi
}

connect() {
  local db=$1 err
  if err=$("$PSQL" -X -w -At -d "$db" -c 'select 1' 2>&1); then
    return 0
  fi
  if "$PSQL" -X -w -At -h 127.0.0.1 -d "$db" -c 'select 1' >/dev/null 2>&1; then
    PGH=(-h 127.0.0.1)
    return 0
  fi
  if sudo -n -u postgres "$PSQL" -X -w -At -d "$db" -c 'select 1' >/dev/null 2>&1; then
    AS_POSTGRES=1
    return 0
  fi
  echo "não consegui ligar à base $db."
  echo "como $(id -un): $(echo "$err" | head -n 2 | tr '\n' ' ')"
  echo "como postgres: o sudo pede password ou não é permitido."
  echo "Para correres na tua sessão SSH: sudo -u postgres psql -d $db"
  return 1
}

# Põe em REASON o motivo para recusar o SQL; se o aceitar, põe em S_CLEAN a instrução sem
# o ; final nem os espaços e comentários do início, e em S_KIND a primeira palavra.
check_sql() {
  local sql=$1 s lower first
  [ "${#sql}" -gt 4000 ] && { REASON="a query tem mais de 4000 caracteres"; return; }
  [[ $sql == *[[:cntrl:]]* ]] && { REASON="a query tem caracteres de controlo (mudanças de linha incluídas)"; return; }
  [[ $sql == *\\* ]] && { REASON="a query tem '\\', que o psql leria como um comando seu"; return; }

  # Tira espaços e comentários /* */ do início. Um comentário -- tapava o resto da linha.
  s=$sql
  while :; do
    s="${s#"${s%%[![:space:]]*}"}"
    if [[ $s == /\** ]]; then
      [[ $s == *\*/* ]] || { REASON="comentário /* sem fim"; return; }
      s=${s#*\*/}
      continue
    fi
    break
  done
  [[ $s == --* ]] && { REASON="a query começa por um comentário -- e não tem nada depois"; return; }

  # Um ; só no fim. Qualquer outro, mesmo dentro de texto, é recusado.
  s="${s%"${s##*[![:space:]]}"}"
  s=${s%;}
  [[ $s == *\;* ]] && { REASON="só uma instrução: o ';' só pode vir no fim"; return; }

  lower=$(printf '%s' "$s" | tr 'A-Z' 'a-z')
  first=${lower%%[^a-z]*}
  case "$first" in
    select | with | show) ;;
    explain)
      if [[ $lower =~ analy[sz]e ]]; then
        REASON="EXPLAIN com ANALYZE executa a query; usa EXPLAIN sem ANALYZE"
        return
      fi
      ;;
    *)
      REASON="só SELECT, WITH, SHOW e EXPLAIN; esta começa por '${first:-?}'"
      return
      ;;
  esac
  S_KIND=$first
  # U&"..." e U&'...' escrevem um nome ou um texto em escapes Unicode, que nenhuma regra
  # de nomes lê (U&"pg!0074erminate_backend" UESCAPE '!'). Recusados de todo.
  if [[ $lower =~ $UNICODE_ESC ]]; then
    REASON="a query usa a sintaxe U& (escapes Unicode), que esconde nomes de funções"
    return
  fi
  if [[ $lower =~ $FORBIDDEN ]]; then
    REASON="a query chama ${BASH_REMATCH[2]}, que tem efeitos fora da leitura ou executa SQL vindo de texto"
    return
  fi
  # SELECT INTO e FOR UPDATE não precisam de regra: a transação de leitura recusa-os.
  S_CLEAN=$s
}

main() {
  if [ "$#" -ne 2 ]; then
    echo "uso: pg-query.sh <base de dados> <sql>" >&2
    return 2
  fi
  local db=$1 sql=$2
  if ! [[ $db =~ ^[A-Za-z_][A-Za-z0-9_-]{0,62}$ ]]; then
    echo "nome de base de dados inválido: $db" >&2
    return 2
  fi
  REASON=""
  S_CLEAN=""
  S_KIND=""
  check_sql "$sql"
  if [ -n "$REASON" ] || [ -z "$S_CLEAN" ]; then
    echo "query recusada: ${REASON:-vazia}" >&2
    return 2
  fi
  cd / || return 1

  if ! find_psql; then
    echo "psql: não instalado"
    return 1
  fi
  connect "$db" || return 1

  echo "== Query em $db =="
  echo "$S_CLEAN;"
  if [ "$REVEAL" = 1 ] || [ "$S_KIND" = show ]; then
    echo "== Resultado =="
    query_input | run_psql -X -w -q -v ON_ERROR_STOP=1 -P pager=off -P footer=on -d "$db" 2>&1
    return
  fi
  if [ "$S_KIND" = explain ]; then
    local rc
    echo "== Plano (estimativas de linhas por faixas) =="
    query_input | run_psql -X -w -q -v ON_ERROR_STOP=1 -P pager=off -P footer=on -d "$db" 2>&1 | band_rows
    rc=${PIPESTATUS[1]}
    echo "As estimativas de linhas saem só por faixas, e os custos não saem. Para os ver, chama de novo com reveal: o operador tem de aprovar."
    return "$rc"
  fi
  echo "== Resultado (valores mascarados) =="
  # Sem alinhamento e com um NUL entre registos: o tr faz de cada registo uma linha (e das
  # mudanças de linha dentro de um valor, espaços), e o awk só guarda a primeira linha, os
  # nomes das colunas, e a última, o rodapé "(N rows)", de que só sai a faixa de N. Nenhum
  # valor sai daqui. Os erros
  # vão pelo outro descritor para mask_errors, porque a mensagem pode citar um valor. O
  # código de saída é o do psql.
  {
    {
      query_input | run_psql -X -w -q -v ON_ERROR_STOP=1 -A -0 -P pager=off -P footer=on -d "$db" |
        tr '\n\0' ' \n' | awk '
          NR == 1 { head = $0 }
          $0 !~ /^ *$/ { last = $0 }
          END {
            if (NR == 0) exit
            print "colunas: " head
            if (last ~ /^\([0-9]+ rows?\) *$/) {
              n = last
              gsub(/[^0-9]/, "", n)
              n += 0
              if (n <= 1) band = n
              else if (n <= 10) band = "2 to 10"
              else if (n <= 100) band = "11 to 100"
              else band = "more than 100"
              print "linhas: " band
            } else print "linhas: não consegui contar"
            print "Os valores das linhas estão mascarados, e o número de linhas sai só por faixas. Para os ver, chama de novo com reveal: o operador tem de aprovar."
          }'
      exit "${PIPESTATUS[1]}"
    } 2>&1 1>&4 | mask_errors
    return "${PIPESTATUS[0]}"
  } 4>&1
}

# As estimativas de linhas de um plano, em qualquer formato do EXPLAIN (rows=N no texto,
# "Plan Rows": N no JSON, Plan Rows: N no YAML, <Plan-Rows>N</Plan-Rows> no XML), trocadas
# pela faixa do número, como a contagem de linhas de um SELECT. Os custos (cost=a..b,
# Startup Cost, Total Cost) saem como "?": a diferença entre dois custos devolve o número.
band_rows() {
  awk '
    function band(n) {
      n += 0
      if (n <= 1) return n
      if (n <= 10) return "2 to 10"
      if (n <= 100) return "11 to 100"
      return "more than 100"
    }
    function no_cost(s,   key) {
      while (match(s, /(Startup|Total) Cost"?: *[0-9][0-9.e+]*/)) {
        key = substr(s, RSTART, RLENGTH)
        sub(/[0-9][0-9.e+]*$/, "?", key)
        s = substr(s, 1, RSTART - 1) key substr(s, RSTART + RLENGTH)
      }
      return s
    }
    {
      line = $0
      gsub(/cost=[0-9.e+]+\.\.[0-9.e+]+/, "cost=?", line)
      line = no_cost(line)
      gsub(/<Startup-Cost>[0-9.e+]+</, "<Startup-Cost>?<", line)
      gsub(/<Total-Cost>[0-9.e+]+</, "<Total-Cost>?<", line)
      out = ""
      while (match(line, /(rows=|Plan Rows": *|Plan Rows: *|<Plan-Rows>)[0-9][0-9.e+]*/)) {
        hit = substr(line, RSTART, RLENGTH)
        num = hit
        sub(/^[^0-9]*/, "", num)
        out = out substr(line, 1, RSTART - 1) substr(hit, 1, length(hit) - length(num)) "[" band(num) "]"
        line = substr(line, RSTART + RLENGTH)
      }
      print out line
    }'
}

query_input() {
  printf '%s\n' \
    'BEGIN READ ONLY;' \
    "SET LOCAL statement_timeout = '15s';" \
    "$S_CLEAN;" \
    'ROLLBACK;'
}

# Com os valores mascarados, a mensagem de um erro pode citar um valor das linhas: um cast
# para regclass, regtype ou regnamespace faz de um valor o nome que "não existe". Por isso
# um erro conhecido sai inteiro só quando cada "..." que cita está na própria query (é teu,
# não das linhas); senão sai só o tipo de erro. Um erro desconhecido diz só que houve erro.
# LINE e o ^ repetem a query; HINT, DETAIL e CONTEXT ficam escondidos.
mask_errors() {
  Q="$S_CLEAN" awk '
    function from_query(msg,   rest, tok, q) {
      if (msg !~ /"/) return 0
      q = tolower(ENVIRON["Q"])
      rest = msg
      while (match(rest, /"[^"]*"/)) {
        tok = tolower(substr(rest, RSTART + 1, RLENGTH - 2))
        if (tok == "" || index(q, tok) == 0) return 0
        rest = substr(rest, RSTART + RLENGTH)
      }
      return 1
    }
    /ERROR: / {
      msg = $0
      sub(/.*ERROR: +/, "", msg)
      kind = ""
      if (msg ~ /^syntax error at /) kind = "erro de sintaxe na query"
      else if (msg ~ /^relation "[^"]*" does not exist$/) kind = "uma tabela ou vista da query não existe"
      else if (msg ~ /^(column .* does not exist|column reference "[^"]*" is ambiguous|missing FROM-clause entry for table "[^"]*")$/) kind = "uma coluna ou tabela da query não existe ou é ambígua"
      else if (msg ~ /^schema "[^"]*" does not exist$/) kind = "um esquema da query não existe"
      else if (msg ~ /^(function .* does not exist|operator does not exist: )/) kind = "uma função ou operador da query não existe para estes tipos"
      else if (msg ~ /^permission denied for /) kind = "sem permissão para ler o que a query pede"
      else if (msg ~ /^canceling statement due to statement timeout$/) kind = "a query passou dos 15s e foi cancelada"
      else if (msg ~ /^cannot execute [A-Z ]+ in a read-only transaction$/) kind = "a query tenta escrever, e a transação é só de leitura"
      if (kind != "" && msg !~ /^(function|operator) / && from_query(msg)) print "ERROR: " msg
      else if (kind != "") print "ERROR: " kind " (o texto do erro fica escondido; com reveal vês o erro inteiro)."
      else print "ERROR: a query falhou; a mensagem fica escondida porque pode trazer valores das linhas (com reveal vês o erro inteiro)."
      next
    }
    /^LINE [0-9]+: / || /^ *\^ *$/ { print; next }
    /^[ \t]*$/ { next }
    { if (!hidden) print "[detalhe do erro escondido]"; hidden = 1 }'
}

main "$@" 2>&1 | awk -v max="$MAX_LINES" '
  { if (length($0) > 2000) $0 = substr($0, 1, 2000) " [linha cortada]"; print }
  NR >= max { print "[saída cortada em " max " linhas; usa LIMIT]"; exit }'
rc=${PIPESTATUS[0]}
[ "$rc" = 141 ] && rc=0
exit "$rc"
