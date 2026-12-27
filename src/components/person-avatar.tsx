import { photoUrls } from "@/lib/photos";
import { Avatar } from "./ui";

/** Someone's profile picture, or their initials while they don't have one. Server components only. */
export async function PersonAvatar({ id, name, size }: { id: number; name: string; size?: number }) {
  return <Avatar name={name} size={size} photo={(await photoUrls()).get(id)} />;
}
