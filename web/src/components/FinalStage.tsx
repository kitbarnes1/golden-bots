import type { CSSProperties } from 'react';
import { formatMoney } from '@gb/shared';
import type { FinalView, SeatView } from '../lib/gameState';
import { SEAT_COLORS } from '../lib/gameState';
import { ChoiceBall } from './Ball';
import { TalkTag, talkClass, talkStyle, VoiceBars, type SeatTalk } from './Talking';

interface Props {
  final: FinalView;
  seats: SeatView[];
  thinking: number[];
  /** Who's talking, or being talked to, by seat. */
  talkOf?: (seat: number) => SeatTalk | undefined;
  /** Present when the human must choose now. */
  choosing?: { onChoose: (choice: 'split' | 'steal') => void; busy: boolean };
}

const OUTCOME_TEXT = {
  both_split: 'Both split: the jackpot is shared',
  one_steal: 'One stole',
  both_steal: 'Both stole: nobody wins',
} as const;

export function FinalStage({ final, seats, thinking, talkOf, choosing }: Props) {
  const revealed = final.outcome !== undefined;
  return (
    <section className="final" aria-label="Split or Steal">
      <div className="final__jackpot">
        <span className="caption">
          <span className="board__jackpot-label">Split or Steal</span>
          <span className="board__jackpot-value">{formatMoney(final.jackpot)}</span>
        </span>
        {revealed && <span className={`final__outcome final__outcome--${final.outcome}`}>{OUTCOME_TEXT[final.outcome!]}</span>}
      </div>
      <div className="final__players">
        {final.seats.map((seatNo) => {
          const seat = seats[seatNo]!;
          const choice = seat.finalChoice;
          const payout = final.payouts?.find((p) => p.seat === seatNo)?.amount;
          const talk = talkOf?.(seatNo);
          return (
            <div
              key={seatNo}
              className={`final__player ${thinking.includes(seatNo) ? 'podium--thinking' : ''}${talkClass(talk, 'podium')}`}
              style={{ '--seat': SEAT_COLORS[seatNo % SEAT_COLORS.length], ...talkStyle(talk) } as CSSProperties}
            >
              <div className="podium__name">
                {talk?.to !== undefined && <VoiceBars still={!talk.audible} />}
                <span className="plate">{seat.info.name}</span>
                {talk && <TalkTag talk={talk} />}
              </div>
              <div className="podium__model">
                {seat.info.kind === 'human'
                  ? 'Human'
                  : seat.info.modelLabel && seat.info.modelLabel !== seat.info.name
                    ? seat.info.modelLabel
                    : seat.info.model}
              </div>
              <div className="final__balls">
                {revealed && choice ? (
                  <ChoiceBall choice={choice} revealed />
                ) : (
                  <>
                    <ChoiceBall choice="split" revealed={false} size="md" />
                    <ChoiceBall choice="steal" revealed={false} size="md" />
                  </>
                )}
              </div>
              <div className="final__status">
                {revealed ? (
                  <>
                    {payout !== undefined && <span className="badge badge--win">Takes home {formatMoney(payout)}</span>}
                    {choice === 'steal' && final.promised[seatNo] !== undefined && (
                      <span className="badge badge--lie" title={`Before the reveal: “${final.promised[seatNo]}”`}>
                        Promised to split
                      </span>
                    )}
                  </>
                ) : seat.choiceLocked ? (
                  <span className="badge">Has chosen</span>
                ) : (
                  thinking.includes(seatNo) && <span className="badge badge--thinking">Thinking…</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {choosing && (
        <div className="final__choose">
          <p>Make your choice. The other player won't see it until you both reveal.</p>
          <div className="final__choose-buttons">
            {(['split', 'steal'] as const).map((choice) => (
              <button key={choice} type="button" className="final__pick" aria-label={choice === 'split' ? 'Split' : 'Steal'} disabled={choosing.busy} onClick={() => choosing.onChoose(choice)}>
                <ChoiceBall choice={choice} revealed size="xl" />
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
