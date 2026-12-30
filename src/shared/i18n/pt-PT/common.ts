import type en from '../en/common'

const common: Record<keyof typeof en, string> = {
  cancel: 'Cancelar',
  save: 'Guardar',
  delete: 'Eliminar',
  close: 'Fechar',
  ok: 'OK',
  retry: 'Tentar novamente',
  copy: 'Copiar',
  rename: 'Mudar o nome',
  open: 'Abrir',
  edit: 'Editar',
  yes: 'Sim',
  no: 'Não',
  loading: 'A carregar',
  none: 'Nenhum',
  unknown: 'Desconhecido',
  'wait.permission': 'Pede a tua permissão',
  'wait.question': 'Tem uma pergunta para ti',
  'wait.signin': 'Precisa que inicies sessão',
  'wait.error': 'Parou com um erro',
  'wait.input': 'À tua espera'
}

export default common
