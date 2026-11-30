import { useEffect, useRef } from 'react'
import { useAssistantTalk } from '../lib/assistant-talk'
import { presenceKey, presenceOf, type PresenceInput } from '../lib/assistant-presence-pure'

// Sends Argos's presence from the main window to main, which passes it on to the summon
// window and the mini orb. Draws nothing. Its own component so the talk store, which changes
// on every piece of a streamed answer, re-renders only this and not App. App mounts it only
// while the gate is on: main forgets the presence when the gate goes off, so mounting again
// sends it afresh even when nothing changed. Otherwise only a change is sent.

type Props = Omit<PresenceInput, 'talk'>

export default function AssistantPresenceSync(props: Props) {
  const talk = useAssistantTalk()
  const presence = presenceOf({ ...props, talk: talk.phase })
  const key = presenceKey(presence)
  const sent = useRef('')
  useEffect(() => {
    if (sent.current === key) return
    sent.current = key
    window.electronAPI.assistantSetPresence(presence)
    // presence is a function of key: the key alone says when to send.
  }, [key])
  return null
}
