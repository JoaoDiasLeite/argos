import { useEffect, useRef } from 'react'

interface Props {
  text: string
  /** Said aloud (an answer or a note), not the quiet resting line. */
  loud: boolean
  /** The text is still arriving (an answer streaming in): follow its end. */
  streaming: boolean
}

/** What Argos says. A long answer scrolls inside it, and nothing else on the view does. */
export default function AssistantCaption({ text, loud, streaming }: Props) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (streaming && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [streaming, text])
  return (
    <p ref={ref} className={`assistant-caption${loud ? '' : ' quiet'}`}>
      {text}
    </p>
  )
}
