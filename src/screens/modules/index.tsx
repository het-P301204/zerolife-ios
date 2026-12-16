/* Module router: #/m/<module>[/<sub>] → dedicated, fully functional module screens. */
import { WeightScreen } from './Weight';
import { ExpensesScreen } from './Expenses';
import { ReadingScreen } from './Reading';
import { GymScreen } from './Gym';
import { CyberScreen, GrowthScreen } from './Learning';
import { HabitsScreen, GoalsScreen, TasksScreen } from './Life';
import { SleepScreen, WaterScreen, FocusScreen, JournalScreen, CalendarScreen } from './Wellbeing';
import { WisdomScreen, GitaScreen, AchievementsScreen } from './Wisdom';
import { Empty, SubHeader } from '../../ui/kit';
import { back } from '../../ui/router';
import { Compass } from 'lucide-react';

export default function Modules({ path }: { path: string }) {
  const [, , mod, sub] = path.split('/');
  switch (mod) {
    case 'weight':
      return <WeightScreen />;
    case 'expenses':
      return <ExpensesScreen />;
    case 'reading':
      return <ReadingScreen />;
    case 'gym':
      return <GymScreen />;
    case 'cyber':
      return <CyberScreen />;
    case 'growth':
      return <GrowthScreen />;
    case 'habits':
      return <HabitsScreen />;
    case 'goals':
      return <GoalsScreen />;
    case 'tasks':
      return <TasksScreen />;
    case 'sleep':
      return <SleepScreen />;
    case 'water':
      return <WaterScreen />;
    case 'focus':
      return <FocusScreen />;
    case 'journal':
      return <JournalScreen />;
    case 'calendar':
      return <CalendarScreen />;
    case 'wisdom':
      return <WisdomScreen />;
    case 'gita':
      return <GitaScreen sub={sub} />;
    case 'achievements':
      return <AchievementsScreen />;
    default:
      return (
        <div className="screen sub">
          <SubHeader title="Not found" onBack={() => back()} />
          <Empty icon={<Compass />} title="This page doesn't exist" body="It may have moved. Head back to More." />
        </div>
      );
  }
}
