// App icon set, from Hugeicons (free, stroke-rounded). Every icon used in the UI
// is mapped here once, so pages import semantic names from "@/components/icons".
import { HugeiconsIcon } from "@hugeicons/react";
// One file per icon (aliased in vite.config.ts): the package index is 21 MB,
// which made dev mode slow to load.
import CleanIcon from "@hugeicons-icon/CleanIcon";
import LockIcon from "@hugeicons-icon/LockIcon";
import PieChart01Icon from "@hugeicons-icon/PieChart01Icon";
import Alert02Icon from "@hugeicons-icon/Alert02Icon";
import ArrowDataTransferHorizontalIcon from "@hugeicons-icon/ArrowDataTransferHorizontalIcon";
import ArrowDown01Icon from "@hugeicons-icon/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons-icon/ArrowRight01Icon";
import Cancel01Icon from "@hugeicons-icon/Cancel01Icon";
import CancelCircleIcon from "@hugeicons-icon/CancelCircleIcon";
import CheckmarkCircle02Icon from "@hugeicons-icon/CheckmarkCircle02Icon";
import CircleIcon from "@hugeicons-icon/CircleIcon";
import CommandLineIcon from "@hugeicons-icon/CommandLineIcon";
import ComputerTerminal01Icon from "@hugeicons-icon/ComputerTerminal01Icon";
import ContainerIcon from "@hugeicons-icon/ContainerIcon";
import Copy01Icon from "@hugeicons-icon/Copy01Icon";
import CpuIcon from "@hugeicons-icon/CpuIcon";
import CrownIcon from "@hugeicons-icon/CrownIcon";
import CubeIcon from "@hugeicons-icon/CubeIcon";
import DashboardSquare01Icon from "@hugeicons-icon/DashboardSquare01Icon";
import Delete02Icon from "@hugeicons-icon/Delete02Icon";
import DocumentCodeIcon from "@hugeicons-icon/DocumentCodeIcon";
import Download04Icon from "@hugeicons-icon/Download04Icon";
import EraserIcon from "@hugeicons-icon/EraserIcon";
import FolderOpenIcon from "@hugeicons-icon/FolderOpenIcon";
import Hammer01Icon from "@hugeicons-icon/Hammer01Icon";
import HardDriveIcon from "@hugeicons-icon/HardDriveIcon";
import InformationCircleIcon from "@hugeicons-icon/InformationCircleIcon";
import Layers01Icon from "@hugeicons-icon/Layers01Icon";
import LinkSquare02Icon from "@hugeicons-icon/LinkSquare02Icon";
import Loading03Icon from "@hugeicons-icon/Loading03Icon";
import Logout03Icon from "@hugeicons-icon/Logout03Icon";
import LogsIcon from "@hugeicons-icon/LogsIcon";
import MinusSignIcon from "@hugeicons-icon/MinusSignIcon";
import Moon02Icon from "@hugeicons-icon/Moon02Icon";
import NetworkIcon from "@hugeicons-icon/NetworkIcon";
import PauseIcon from "@hugeicons-icon/PauseIcon";
import PlayIcon from "@hugeicons-icon/PlayIcon";
import Plug01Icon from "@hugeicons-icon/Plug01Icon";
import PlusSignIcon from "@hugeicons-icon/PlusSignIcon";
import RefreshIcon from "@hugeicons-icon/RefreshIcon";
import Rocket01Icon from "@hugeicons-icon/Rocket01Icon";
import RotateClockwiseIcon from "@hugeicons-icon/RotateClockwiseIcon";
import Search01Icon from "@hugeicons-icon/Search01Icon";
import ServerStack01Icon from "@hugeicons-icon/ServerStack01Icon";
import Settings02Icon from "@hugeicons-icon/Settings02Icon";
import StopIcon from "@hugeicons-icon/StopIcon";
import Sun03Icon from "@hugeicons-icon/Sun03Icon";
import Tag01Icon from "@hugeicons-icon/Tag01Icon";
import Upload04Icon from "@hugeicons-icon/Upload04Icon";
import WorkflowSquare10Icon from "@hugeicons-icon/WorkflowSquare10Icon";
import { cn } from "@/lib/utils";

type IconData = Parameters<typeof HugeiconsIcon>[0]["icon"];
export type Icon = (props: { className?: string; strokeWidth?: number }) => React.JSX.Element;

function make(icon: IconData, extra?: string): Icon {
  // Sized by CSS (Tailwind `size-*`), so the 16px default only applies when unset.
  const C: Icon = ({ className, strokeWidth = 1.8 }) => (
    <HugeiconsIcon icon={icon} size={16} strokeWidth={strokeWidth} className={cn("shrink-0", extra, className)} />
  );
  return C;
}

// Navigation
export const Overview = make(DashboardSquare01Icon);
export const Container = make(ContainerIcon);
export const Layers = make(Layers01Icon);
export const HardDrive = make(HardDriveIcon);
export const Network = make(NetworkIcon);
export const FileCode2 = make(DocumentCodeIcon);
export const Workflow = make(WorkflowSquare10Icon);
export const Hammer = make(Hammer01Icon);
export const ScrollText = make(LogsIcon);
export const Settings = make(Settings02Icon);

// Actions
export const Play = make(PlayIcon);
export const Square = make(StopIcon);
export const Pause = make(PauseIcon);
export const RotateCw = make(RotateClockwiseIcon);
export const RefreshCw = make(RefreshIcon);
export const Plus = make(PlusSignIcon);
export const Minus = make(MinusSignIcon);
export const Trash2 = make(Delete02Icon);
export const Download = make(Download04Icon);
export const Upload = make(Upload04Icon);
export const Tag = make(Tag01Icon);
export const Eraser = make(EraserIcon);
export const Copy = make(Copy01Icon);
export const Search = make(Search01Icon);
export const FolderOpen = make(FolderOpenIcon);
export const ExternalLink = make(LinkSquare02Icon);
export const Lock = make(LockIcon);
export const LogOut = make(Logout03Icon);
export const Rocket = make(Rocket01Icon);
export const Plug = make(Plug01Icon);
export const ArrowRightLeft = make(ArrowDataTransferHorizontalIcon);
export const X = make(Cancel01Icon);
export const ChevronDown = make(ArrowDown01Icon);
export const ChevronRight = make(ArrowRight01Icon);

// Status & misc
export const Loader2 = make(Loading03Icon, "animate-spin");
export const CheckCircle2 = make(CheckmarkCircle02Icon);
export const XCircle = make(CancelCircleIcon);
export const AlertTriangle = make(Alert02Icon);
export const Info = make(InformationCircleIcon);
export const Circle = make(CircleIcon);
export const Box = make(CubeIcon);
export const Cpu = make(CpuIcon);
export const Crown = make(CrownIcon);
export const Server = make(ServerStack01Icon);
export const SquareTerminal = make(ComputerTerminal01Icon);
export const Terminal = make(CommandLineIcon);
export const Sun = make(Sun03Icon);
export const Moon = make(Moon02Icon);

export const PieChart = make(PieChart01Icon);
export const Broom = make(CleanIcon);
