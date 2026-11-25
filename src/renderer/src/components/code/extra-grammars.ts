import Prism from 'prismjs'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-csharp'

export const extraGrammars = {
  java: Prism.languages.java,
  bash: Prism.languages.bash,
  csharp: Prism.languages.csharp,
}
