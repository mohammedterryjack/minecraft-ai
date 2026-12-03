import { withStallPhase } from '../utils/event_loop_guard.js';
import { wrapBotForApiTiming } from '../utils/bot_api_timing.js';

// fix75: an interrupt source is { kind, by }: kind is what fired it (preempt, timeout, mode, stall, death, player,
// process-error, exception, command, self-prompter, practice), by says which one. Missing or malformed is our bug: throw.
export function checkInterruptSource(source) {
    if (!source || typeof source !== 'object' || typeof source.kind !== 'string' || !source.kind || typeof source.by !== 'string' || !source.by)
        throw new Error(`interrupt without a source: ${JSON.stringify(source)} (every interrupt must say { kind, by } where it fires)`);
}

export class ActionManager {
    constructor(agent) {
        this.agent = agent;
        this.executing = false;
        this.currentActionLabel = '';
        this.currentActionFn = null;
        this.timedout = false;
        // fix75: what cut the running action off, recorded where the interrupt fires (agent.requestInterrupt). Reset when an
        // action starts; returned with that action's result as `interruptedBy`. Before, only pre-emption recorded itself
        // (fix14 lastInterruptBy, set by the NEW action before it stopped the old one), so a timeout or a mode/stall/death/
        // player interrupt left it unset, and since fix51 (fea5d83) voyager's _interruptReason threw on that.
        this.interruptSource = null;
        this.resume_func = null;
        this.resume_name = '';
        this.last_action_time = 0;
        this.recent_action_counter = 0;
    }

    async resumeAction(actionFn, timeout) {
        return this._executeResume(actionFn, timeout);
    }

    async runAction(actionLabel, actionFn, { timeout, resume = false } = {}) {
        if (resume) {
            return this._executeResume(actionLabel, actionFn, timeout);
        } else {
            return this._executeAction(actionLabel, actionFn, timeout);
        }
    }

    // fix75: every stop names its source ({ kind, by }); see agent.requestInterrupt
    async stop(source) {
        checkInterruptSource(source);
        if (!this.executing) return;
        const timeout = setTimeout(() => {
            this.agent.cleanKill('Code execution refused stop after 10 seconds. Killing process.');
        }, 10000);
        while (this.executing) {
            this.agent.requestInterrupt(source);
            console.log('waiting for code to finish executing...');
            await new Promise(resolve => setTimeout(resolve, 300));
        }
        clearTimeout(timeout);
    } 

    // fix75: the first interrupt of the running action is the one that cut it off; later ones (stop() re-requests every
    // poll, a second source racing the first) do not overwrite it. No action running: nothing is cut off, nothing recorded.
    noteInterrupt(source) {
        checkInterruptSource(source);
        if (!this.executing) return;
        if (this.interruptSource === null) this.interruptSource = source;
    }

    cancelResume() {
        this.resume_func = null;
        this.resume_name = null;
    }

    async _executeResume(actionLabel = null, actionFn = null, timeout = 10) {
        const new_resume = actionFn != null;
        if (new_resume) { // start new resume
            this.resume_func = actionFn;
            assert(actionLabel != null, 'actionLabel is required for new resume');
            this.resume_name = actionLabel;
        }
        if (this.resume_func != null && (this.agent.isIdle() || new_resume) && (!this.agent.self_prompter.isActive() || new_resume)) {
            this.currentActionLabel = this.resume_name;
            let res = await this._executeAction(this.resume_name, this.resume_func, timeout);
            this.currentActionLabel = '';
            return res;
        } else {
            return { success: false, message: null, interrupted: false, timedout: false };
        }
    }

    async _executeAction(actionLabel, actionFn, timeout = 10) {
        let TIMEOUT;
        try {
            if (this.last_action_time > 0) {
                let time_diff = Date.now() - this.last_action_time;
                if (time_diff < 20) {
                    this.recent_action_counter++;
                }
                else {
                    this.recent_action_counter = 0;
                }
                if (this.recent_action_counter > 3) {
                    console.warn('Fast action loop detected, cancelling resume.');
                    this.cancelResume(); // likely cause of repetition
                }
                if (this.recent_action_counter > 5) {
                    console.error('Infinite action loop detected, shutting down.');
                    this.agent.cleanKill('Infinite action loop detected, shutting down.');
                    return { success: false, message: 'Infinite action loop detected, shutting down.', interrupted: false, timedout: false };
                }
            }
            this.last_action_time = Date.now();
            console.log('executing code...\n');

            // await current action to finish (executing=false), with 10 seconds timeout
            // also tell agent.bot to stop various actions
            if (this.executing) {
                console.log(`action "${actionLabel}" trying to interrupt current action "${this.currentActionLabel}"`);
            }
            await this.stop({ kind: 'preempt', by: actionLabel });   // fix75: recorded on the pre-empted action (was fix14 lastInterruptBy)

            // clear bot logs and reset interrupt code
            this.agent.clearBotLogs();
            this.interruptSource = null;   // fix75: this action's own record starts empty
            this.timedout = false;   // fix75: was never reset (8d5c995): after one timeout every later action reported timedout

            this.executing = true;
            this.currentActionLabel = actionLabel;
            this.currentActionFn = actionFn;

            // timeout in minutes
            if (timeout > 0) {
                TIMEOUT = this._startTimeout(timeout);
            }

            // start the action
            await withStallPhase(`action:${actionLabel}`, async () => {
                const timedBot = wrapBotForApiTiming(this.agent.bot);
                if (timedBot !== this.agent.bot) this.agent.bot = timedBot;
                await actionFn();
            });

            // mark action as finished + cleanup
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);

            // get bot activity summary
            let output = this.getBotOutputSummary();
            let interrupted = this.agent.bot.interrupt_code;
            let timedout = this.timedout;
            const interruptedBy = this.interruptSource;
            this.agent.clearBotLogs();

            // if not interrupted and not generating, emit idle event
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }

            // return action status report
            return { success: true, message: output, interrupted, timedout, interruptedBy };
        } catch (err) {
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);
            this.cancelResume();
            console.error("Code execution triggered catch:", err);
            // Log the full stack trace
            console.error(err.stack);
            await this.stop({ kind: 'exception', by: actionLabel });
            err = err.toString();

            let message = this.getBotOutputSummary() +
                '!!Code threw exception!!\n' +
                'Error: ' + err + '\n' +
                'Stack trace:\n' + err.stack+'\n';

            let interrupted = this.agent.bot.interrupt_code;
            const timedout = this.timedout, interruptedBy = this.interruptSource;   // fix75: was a literal timedout:false
            this.agent.clearBotLogs();
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }
            return { success: false, message, interrupted, timedout, interruptedBy };
        }
    }

    getBotOutputSummary() {
        const { bot } = this.agent;
        // fix247: an interrupted run keeps its output. It was returned as '' when interrupt_code was set, so every stalled or
        //         mode-interrupted run reached the learner, the critic and the repair prompt as "output: (none)" - the skill's own
        //         log lines (where it walked, what it dug, why it stopped) were dropped exactly for the runs that failed (live
        //         3 Dec 20:41/20:45 GMT: collectLogs stalled twice in collectBlock with no trace of which step hung). Whether
        //         the run was cut is reported separately (res.interrupted / interruptedBy).
        let output = bot.output;
        // fix96: the whole output (it was cut to its first and last 250 chars when longer than 500); this is the execution
        //        output every attempt's feedback and critic read
        output = 'Action output:\n' + output.toString();
        bot.output = '';
        return output;
    }

    _startTimeout(TIMEOUT_MINS = 10) {
        return setTimeout(async () => {
            console.warn(`Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            this.timedout = true;
            this.agent.history.add('system', `Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            await this.stop({ kind: 'timeout', by: `${TIMEOUT_MINS}-minute action limit` }); // last attempt to stop
        }, TIMEOUT_MINS * 60 * 1000);
    }

}